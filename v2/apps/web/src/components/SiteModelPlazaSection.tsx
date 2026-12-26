import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "wouter";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FlaskConical,
  Info,
  LayoutGrid,
  RefreshCw,
  Search,
  Table2,
  Wrench,
  X,
} from "lucide-react";
import { CHANNEL_TAG_MAP, fmtMoney, formatRelativeTime, type ChannelTagId } from "@relay/shared";
import type { SiteLivePriceCheckResponse, SiteQuotesResponse } from "../lib/api";
import { ChannelTagBadges } from "./ChannelTagBadges";
import { V3EmptyState, V3SectionHeader, V3SegmentedControl } from "./V3Primitives";

export type SiteQuoteRow = SiteQuotesResponse["rows"][number];

export type ModelVendorId =
  | "all"
  | "anthropic"
  | "openai"
  | "deepseek"
  | "google"
  | "qwen"
  | "zhipu"
  | "meta"
  | "xai"
  | "media"
  | "other";

export type BillingFilterId = "all" | "token" | "call" | "free";

export interface VendorMeta {
  id: ModelVendorId;
  label: string;
  dotCls: string;
  keyword: string;
}

export const MODEL_VENDOR_LIST: ReadonlyArray<VendorMeta> = [
  { id: "all", label: "全部", dotCls: "bg-slate-400 dark:bg-slate-500", keyword: "" },
  { id: "anthropic", label: "Claude", dotCls: "bg-amber-500", keyword: "claude" },
  { id: "openai", label: "GPT", dotCls: "bg-emerald-500", keyword: "gpt" },
  { id: "deepseek", label: "DeepSeek", dotCls: "bg-blue-600", keyword: "deepseek" },
  { id: "google", label: "Gemini", dotCls: "bg-sky-500", keyword: "gemini" },
  { id: "qwen", label: "Qwen", dotCls: "bg-violet-500", keyword: "qwen" },
  { id: "zhipu", label: "GLM", dotCls: "bg-cyan-500", keyword: "glm" },
  { id: "meta", label: "Llama", dotCls: "bg-indigo-500", keyword: "llama" },
  { id: "xai", label: "Grok", dotCls: "bg-slate-700 dark:bg-slate-300", keyword: "grok" },
  { id: "media", label: "生图/视频", dotCls: "bg-fuchsia-500", keyword: "image" },
  { id: "other", label: "其他", dotCls: "bg-slate-400", keyword: "" },
];

const VENDOR_MAP: Record<ModelVendorId, VendorMeta> = MODEL_VENDOR_LIST.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<ModelVendorId, VendorMeta>,
);

export function getVendorMeta(id: ModelVendorId): VendorMeta {
  return VENDOR_MAP[id] ?? VENDOR_MAP.other;
}

const MEDIA_RE =
  /(gpt-image|dall-?e|midjourney|\bmj[_-]|flux|sora|kling|veo\d*|runway|vidu|luma|pika|imagen|ideogram|recraft|stable-diffusion|sdxl|\bsd3\b|seedream|seedance|jimeng|hailuo|wanx|wan2|cogview|cogvideo|minimax-h\d|minimax-video|t2v|i2v|text-to-image|image-gen|sunburst|flare|grok-.*image|gemini-.*image)/i;

export function classifyModelVendor(input: {
  model_slug?: string | null;
  canonical?: string | null;
  family?: string | null;
  kind?: string | null;
}): Exclude<ModelVendorId, "all"> {
  const slug = (input.model_slug || "").trim().toLowerCase();
  const canon = (input.canonical || "").trim().toLowerCase();
  const fam = (input.family || "").trim().toLowerCase();
  const hay = `${slug} ${canon}`;

  if (fam === "image" || fam === "video" || fam === "media" || MEDIA_RE.test(hay)) {
    return "media";
  }
  if (fam === "anthropic" || fam === "claude" || /(claude|anthropic|fable)/i.test(hay)) {
    return "anthropic";
  }
  if (
    fam === "openai" ||
    fam === "gpt" ||
    /(\bgpt\b|gpt-|chatgpt|codex|\bo1\b|\bo1-|\bo3\b|\bo3-|\bo4\b|\bo4-|text-embedding|davinci|openai)/i.test(hay)
  ) {
    return "openai";
  }
  if (fam === "deepseek" || /deepseek/i.test(hay)) {
    return "deepseek";
  }
  if (fam === "google" || fam === "gemini" || /(gemini|gemma|learnlm|palm)/i.test(hay)) {
    return "google";
  }
  if (fam === "qwen" || fam === "alibaba" || /(qwen|\bqwq\b|\bqvq\b|tongyi)/i.test(hay)) {
    return "qwen";
  }
  if (fam === "zhipu" || fam === "glm" || /(glm|chatglm|codegeex|zhipu)/i.test(hay)) {
    return "zhipu";
  }
  if (fam === "meta" || fam === "llama" || /(llama|codellama)/i.test(hay)) {
    return "meta";
  }
  if (fam === "xai" || fam === "grok" || /(grok|\bxai\b)/i.test(hay)) {
    return "xai";
  }
  return "other";
}

export interface NormalizedPlazaProtocol {
  key: string;
  label: string;
  cls: string;
  tip: string;
}

export function normalizePlazaProtocolChip(proto: string): NormalizedPlazaProtocol {
  const low = proto.trim().toLowerCase();
  if (low === "responses" || low === "openai_responses" || low === "openai-response") {
    return {
      key: "responses",
      label: "Responses",
      cls: "bg-violet-50 text-violet-700 ring-1 ring-violet-200/80 dark:bg-violet-950/60 dark:text-violet-300 dark:ring-violet-800/75",
      tip: "支持 OpenAI /v1/responses 协议",
    };
  }
  if (low === "anthropic" || low === "claude" || low === "claude/anthropic") {
    return {
      key: "anthropic",
      label: "Anthropic",
      cls: "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/80 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800/75",
      tip: "支持 Anthropic /v1/messages 原生协议",
    };
  }
  if (low === "gemini") {
    return {
      key: "gemini",
      label: "Gemini",
      cls: "bg-sky-50 text-sky-700 ring-1 ring-sky-200/80 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-800/75",
      tip: "支持 Google Gemini 原生协议",
    };
  }
  if (low === "openai" || low === "chat" || low === "openai_chat") {
    return {
      key: "openai",
      label: "OpenAI",
      cls: "bg-slate-100 text-slate-600 ring-1 ring-slate-200/85 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
      tip: "支持 OpenAI Chat Completions 兼容协议",
    };
  }
  return {
    key: low,
    label: proto,
    cls: "bg-slate-100 text-slate-600 ring-1 ring-slate-200/85 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
    tip: `支持 ${proto} 协议`,
  };
}

function dedupeProtocols(protos?: string[]): NormalizedPlazaProtocol[] {
  if (!protos || protos.length === 0) return [];
  const seen = new Set<string>();
  const out: NormalizedPlazaProtocol[] = [];
  for (const p of protos) {
    const norm = normalizePlazaProtocolChip(p);
    if (!seen.has(norm.key)) {
      seen.add(norm.key);
      out.push(norm);
    }
  }
  return out;
}

export function isQuoteRowFree(r: Pick<SiteQuoteRow, "is_free" | "kind" | "call_cny" | "input_cny" | "output_cny">): boolean {
  if (r.is_free === 1) return true;
  if (r.kind === "call") return r.call_cny === 0;
  return r.input_cny === 0 && (r.output_cny == null || r.output_cny === 0);
}

function buildQuoteCompositeKey(r: SiteQuoteRow): string {
  const raw = (r.raw_model_name || r.rawModelName || "").trim().toLowerCase();
  return `${r.group_name}::${r.lane}::${r.kind}::${raw}`;
}

interface IndexedOffer {
  uid: string;
  row: SiteQuoteRow;
}

function matchesBillingMode(r: SiteQuoteRow, mode: BillingFilterId): boolean {
  if (mode === "all") return true;
  const free = isQuoteRowFree(r);
  if (mode === "free") return free;
  if (mode === "call") return !free && r.kind === "call";
  return !free && r.kind !== "call";
}

async function copyTextHonest(txt: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(txt);
      return true;
    } catch {
      // fall through
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const ta = document.createElement("textarea");
    ta.value = txt;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return Boolean(ok);
  } catch {
    return false;
  }
}

export interface SiteGroupInfo {
  name: string;
  ratio: number;
  desc?: string | null;
  caveats: string[];
}

export interface SiteModelPlazaSectionProps {
  stationName: string;
  modelCount: number;
  verifiedCount: number;
  coverageLow: boolean;
  coverageTitle: string;
  groups: SiteGroupInfo[];
  selectedGroupName: string | null;
  onSelectGroup: (group: string | null) => void;
  qSearch: string;
  onSearchChange: (q: string) => void;
  urlModelParam?: string;
  qLane: string;
  onLaneChange: (lane: string) => void;
  availableQuoteChannels: ChannelTagId[];
  quoteChannels: ChannelTagId[];
  onToggleChannel: (tag: ChannelTagId) => void;
  onClearChannels: () => void;
  quotesData?: SiteQuotesResponse;
  quotesLoading: boolean;
  qPage: number;
  onPageChange: (page: number) => void;
  rateGuarded: boolean;
  modelPlazaQuotaDisplay?: boolean;
  topupNote?: string | null;
  isStaleSnapshot: boolean;
  liveCheck: SiteLivePriceCheckResponse | null;
  liveChecking: boolean;
  liveCheckErr: string;
  onLivePriceCheck: () => void;
  buildSiteSetupHref: (modelSlug?: string, rawModel?: string | null, groupName?: string | null) => string;
  buildSitePlaygroundHref: (modelSlug?: string, rawModel?: string | null, groupName?: string | null) => string;
  renderModelKeyBadge: (slug?: string | null, canonical?: string | null, rowGroup?: string | null) => ReactNode;
  renderModelPerfBadge: (slug?: string | null, canonical?: string | null) => ReactNode;
  renderQuoteExpandedPanel: (
    r: SiteQuoteRow,
    rowProtos: NormalizedPlazaProtocol[],
    copyModelId: string,
    isAliasDiff: boolean,
  ) => ReactNode;
  renderCardDetailNotes?: (r: SiteQuoteRow) => ReactNode;
}

interface AggregatedModelCard {
  slugKey: string;
  model_slug: string;
  canonical: string;
  vendor: Exclude<ModelVendorId, "all">;
  offers: IndexedOffer[];
}

export function SiteModelPlazaSection({
  stationName,
  modelCount,
  verifiedCount,
  coverageLow,
  coverageTitle,
  groups,
  selectedGroupName,
  onSelectGroup,
  qSearch,
  onSearchChange,
  urlModelParam,
  qLane,
  onLaneChange,
  availableQuoteChannels,
  quoteChannels,
  onToggleChannel,
  onClearChannels,
  quotesData,
  quotesLoading,
  qPage,
  onPageChange,
  rateGuarded,
  modelPlazaQuotaDisplay,
  topupNote,
  isStaleSnapshot,
  liveCheck,
  liveChecking,
  liveCheckErr,
  onLivePriceCheck,
  buildSiteSetupHref,
  buildSitePlaygroundHref,
  renderModelKeyBadge,
  renderModelPerfBadge,
  renderQuoteExpandedPanel,
  renderCardDetailNotes,
}: SiteModelPlazaSectionProps) {
  const [viewMode, setViewMode] = useState<"cards" | "table">("cards");
  const [selectedVendor, setSelectedVendor] = useState<ModelVendorId>("all");
  const [selectedBilling, setSelectedBilling] = useState<BillingFilterId>("all");
  const [groupsExpanded, setGroupsExpanded] = useState(false);
  const [cardActiveGroupMap, setCardActiveGroupMap] = useState<Record<string, string>>({});
  const [expandedCardKey, setExpandedCardKey] = useState<string | null>(null);
  const [expandedTableKey, setExpandedTableKey] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<{ key: string; ok: boolean } | null>(null);

  const rows = quotesData?.rows ?? [];
  const totalPages = quotesData?.pagination.totalPages ?? 1;

  // Build group lookup for fast description/caveats lookup
  const groupByNameLower = useMemo(() => {
    const map = new Map<string, SiteGroupInfo>();
    for (const g of groups) {
      map.set(g.name.trim().toLowerCase(), g);
    }
    return map;
  }, [groups]);

  // Assign deterministic unique keys to every row so no quote is ever silently dropped or collides
  const indexedRows = useMemo<IndexedOffer[]>(() => {
    const seen = new Map<string, number>();
    return rows.map((row) => {
      const slugKey = (row.model_slug || row.canonical).trim().toLowerCase();
      const base = `${slugKey}::${buildQuoteCompositeKey(row)}`;
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return {
        uid: count === 1 ? base : `${base}#${count}`,
        row,
      };
    });
  }, [rows]);

  // Aggregate current-page quotes by model_slug so multi-group models render as 1 card (zero dropped rows)
  const aggregatedModels = useMemo<AggregatedModelCard[]>(() => {
    const map = new Map<string, AggregatedModelCard>();
    for (const item of indexedRows) {
      const r = item.row;
      const slugKey = (r.model_slug || r.canonical).trim().toLowerCase();
      let card = map.get(slugKey);
      if (!card) {
        card = {
          slugKey,
          model_slug: r.model_slug,
          canonical: r.canonical,
          vendor: classifyModelVendor(r),
          offers: [],
        };
        map.set(slugKey, card);
      }
      card.offers.push(item);
    }
    const selLower = (selectedGroupName || "").trim().toLowerCase();
    for (const card of map.values()) {
      card.offers.sort((ai, bi) => {
        const a = ai.row;
        const b = bi.row;
        const aSel = selLower && a.group_name.trim().toLowerCase() === selLower ? 0 : 1;
        const bSel = selLower && b.group_name.trim().toLowerCase() === selLower ? 0 : 1;
        if (aSel !== bSel) return aSel - bSel;
        const aDef = a.group_name.trim().toLowerCase() === "default" ? 0 : 1;
        const bDef = b.group_name.trim().toLowerCase() === "default" ? 0 : 1;
        if (aDef !== bDef) return aDef - bDef;
        const aStd = a.lane === "caveat" ? 1 : 0;
        const bStd = b.lane === "caveat" ? 1 : 0;
        if (aStd !== bStd) return aStd - bStd;
        const aPrice = a.kind === "call" ? a.call_cny ?? Infinity : a.input_cny ?? Infinity;
        const bPrice = b.kind === "call" ? b.call_cny ?? Infinity : b.input_cny ?? Infinity;
        return aPrice - bPrice;
      });
    }
    return Array.from(map.values());
  }, [indexedRows, selectedGroupName]);

  // Compute vendor counts & billing counts aligned with current view mode
  const vendorCounts = useMemo(() => {
    const counts: Record<ModelVendorId, number> = {
      all: 0,
      anthropic: 0,
      openai: 0,
      deepseek: 0,
      google: 0,
      qwen: 0,
      zhipu: 0,
      meta: 0,
      xai: 0,
      media: 0,
      other: 0,
    };
    if (viewMode === "cards") {
      for (const card of aggregatedModels) {
        if (!card.offers.some((o) => matchesBillingMode(o.row, selectedBilling))) continue;
        counts.all += 1;
        counts[card.vendor] += 1;
      }
    } else {
      for (const { row: r } of indexedRows) {
        if (!matchesBillingMode(r, selectedBilling)) continue;
        const v = classifyModelVendor(r);
        counts.all += 1;
        counts[v] += 1;
      }
    }
    return counts;
  }, [aggregatedModels, indexedRows, viewMode, selectedBilling]);

  const billingCounts = useMemo(() => {
    const counts: Record<BillingFilterId, number> = { all: 0, token: 0, call: 0, free: 0 };
    if (viewMode === "cards") {
      for (const card of aggregatedModels) {
        if (selectedVendor !== "all" && card.vendor !== selectedVendor) continue;
        counts.all += 1;
        if (card.offers.some((o) => matchesBillingMode(o.row, "token"))) counts.token += 1;
        if (card.offers.some((o) => matchesBillingMode(o.row, "call"))) counts.call += 1;
        if (card.offers.some((o) => matchesBillingMode(o.row, "free"))) counts.free += 1;
      }
    } else {
      for (const { row: r } of indexedRows) {
        if (selectedVendor !== "all" && classifyModelVendor(r) !== selectedVendor) continue;
        counts.all += 1;
        if (isQuoteRowFree(r)) counts.free += 1;
        else if (r.kind === "call") counts.call += 1;
        else counts.token += 1;
      }
    }
    return counts;
  }, [aggregatedModels, indexedRows, viewMode, selectedVendor]);

  // Auto-reset local sidebar filters when server data changes and active bucket becomes empty
  useEffect(() => {
    if (selectedVendor !== "all" && vendorCounts[selectedVendor] === 0 && rows.length > 0) {
      setSelectedVendor("all");
    }
  }, [selectedVendor, vendorCounts, rows.length]);

  useEffect(() => {
    if (selectedBilling !== "all" && billingCounts[selectedBilling] === 0 && rows.length > 0) {
      setSelectedBilling("all");
    }
  }, [selectedBilling, billingCounts, rows.length]);

  // Reset per-page expanded state when server query page/group changes
  useEffect(() => {
    setExpandedCardKey(null);
    setExpandedTableKey(null);
  }, [qPage, selectedGroupName, qSearch, qLane]);

  const filteredCards = useMemo(() => {
    return aggregatedModels.filter((card) => {
      if (selectedVendor !== "all" && card.vendor !== selectedVendor) return false;
      if (selectedBilling !== "all" && !card.offers.some((o) => matchesBillingMode(o.row, selectedBilling))) {
        return false;
      }
      return true;
    });
  }, [aggregatedModels, selectedVendor, selectedBilling]);

  const filteredRows = useMemo(() => {
    return indexedRows.filter(({ row: r }) => {
      if (selectedVendor !== "all" && classifyModelVendor(r) !== selectedVendor) return false;
      if (!matchesBillingMode(r, selectedBilling)) return false;
      return true;
    });
  }, [indexedRows, selectedVendor, selectedBilling]);

  const visibleVendors = useMemo(
    () => MODEL_VENDOR_LIST.filter((v) => (v.id === "all" ? vendorCounts.all > 0 : vendorCounts[v.id] > 0)),
    [vendorCounts],
  );

  const billingOptions = useMemo(
    () =>
      (
        [
          { id: "all" as const, label: "全部", count: billingCounts.all },
          { id: "token" as const, label: "按量", count: billingCounts.token },
          { id: "call" as const, label: "按次", count: billingCounts.call },
          { id: "free" as const, label: "0元免费", count: billingCounts.free },
        ] as const
      ).filter((item) => item.id === "all" || item.count > 0),
    [billingCounts],
  );

  const selectedVendorMeta = getVendorMeta(selectedVendor);
  const showCrossPageVendorSearch =
    selectedVendor !== "all" &&
    totalPages > 1 &&
    Boolean(selectedVendorMeta.keyword) &&
    qSearch.trim().toLowerCase() !== selectedVendorMeta.keyword.toLowerCase();

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyTextHonest(text);
    setCopyState({ key, ok });
    window.setTimeout(() => {
      setCopyState((prev) => (prev?.key === key ? null : prev));
    }, ok ? 1500 : 2400);
  };

  // Group switcher visibility (max 8 by default)
  const selectedGroupIdx = selectedGroupName
    ? groups.findIndex((g) => g.name === selectedGroupName)
    : -1;
  const showAllGroups = groupsExpanded || selectedGroupIdx >= 8;
  const visibleGroups = showAllGroups ? groups : groups.slice(0, 8);
  const activeGroupObj = selectedGroupName
    ? groups.find((g) => g.name === selectedGroupName) ?? null
    : null;

  const hasSidebar = rows.length > 0 && visibleVendors.length > 0;

  return (
    <section
      id="sec-quotes"
      aria-label="模型广场"
      className="scroll-mt-[112px] min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900"
    >
      {/* Header Bar */}
      <V3SectionHeader
        title="模型广场"
        count={quotesData?.pagination.total || modelCount}
        right={
          <div className="flex flex-wrap items-center gap-2">
            {verifiedCount > 0 && (
              <span
                title={coverageTitle}
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium tnum ${
                  coverageLow
                    ? "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                    : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                }`}
              >
                Key 实测可调 {verifiedCount}
                {coverageLow ? ` / 公开 ${modelCount}` : ""} 款
              </span>
            )}
            <button
              type="button"
              disabled={liveChecking}
              onClick={onLivePriceCheck}
              className="inline-flex min-h-[28px] items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/80 px-2.5 py-1 text-[11.5px] font-semibold text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-60 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/60"
            >
              <RefreshCw className={`h-3 w-3 ${liveChecking ? "animate-spin" : ""}`} />
              <span>{liveChecking ? "直连核对中…" : "实时核对官网最新价"}</span>
            </button>
            <V3SegmentedControl<"cards" | "table">
              value={viewMode}
              onChange={setViewMode}
              ariaLabel="切换模型广场视图"
              options={[
                { value: "cards", label: "卡片", icon: <LayoutGrid className="h-3 w-3" /> },
                { value: "table", label: "表格", icon: <Table2 className="h-3 w-3" /> },
              ]}
            />
          </div>
        }
      />

      {/* Top Group Switcher Strip */}
      {groups.length > 0 && (
        <div className="space-y-1.5 border-b border-slate-100 px-3.5 py-2.5 sm:px-4 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] tnum">
            <button
              type="button"
              onClick={() => {
                onSelectGroup(null);
                onPageChange(1);
                setExpandedCardKey(null);
                setExpandedTableKey(null);
              }}
              className={`inline-flex items-center rounded-md border px-2 py-0.5 font-medium transition-colors ${
                !selectedGroupName
                  ? "border-slate-900 bg-slate-900 text-white dark:border-blue-600 dark:bg-blue-600"
                  : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              全部分组
            </button>
            {visibleGroups.map((g) => {
              const active = selectedGroupName === g.name;
              return (
                <button
                  key={g.name}
                  type="button"
                  title={g.desc || g.caveats.join("；") || undefined}
                  onClick={() => {
                    onSelectGroup(active ? null : g.name);
                    onPageChange(1);
                    setExpandedCardKey(null);
                    setExpandedTableKey(null);
                  }}
                  className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 font-medium transition-colors ${
                    active
                      ? "border-blue-600 bg-blue-600 text-white"
                      : "border-slate-200/90 bg-slate-50/75 text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/75 dark:text-slate-200"
                  }`}
                >
                  <span className="max-w-[160px] truncate">{g.name}</span>
                  <span className={`font-mono text-[10.5px] ${active ? "text-blue-100" : "text-slate-400"}`}>
                    ×{g.ratio}
                  </span>
                </button>
              );
            })}
            {groups.length > 8 && (
              <button
                type="button"
                onClick={() => setGroupsExpanded((v) => !v)}
                className="inline-flex items-center gap-0.5 rounded-md px-2 py-0.5 text-[11px] font-semibold text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/50"
              >
                <span>{showAllGroups ? "收起分组" : `展开全部 ${groups.length} 个分组`}</span>
                {showAllGroups ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            )}
          </div>
          {activeGroupObj && (activeGroupObj.desc || activeGroupObj.caveats.length > 0) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {activeGroupObj.desc && <span>当前分组说明：{activeGroupObj.desc}</span>}
              {activeGroupObj.caveats.length > 0 && (
                <span className="font-medium text-amber-700 dark:text-amber-300">
                  限制提示：{activeGroupObj.caveats.join("；")}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Search + Lane + Channel Filter Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/45 px-3.5 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-950/35">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={qSearch}
              onChange={(e) => {
                onSearchChange(e.target.value);
                onPageChange(1);
              }}
              placeholder="搜模型名，如 claude / gpt / deepseek"
              className="min-h-[32px] w-full rounded-lg border border-slate-200 bg-white py-1 pl-8 pr-7 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
            />
            {qSearch && (
              <button
                type="button"
                onClick={() => {
                  onSearchChange("");
                  onPageChange(1);
                }}
                aria-label="清空搜索"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {urlModelParam && (
            <button
              type="button"
              onClick={() => {
                onSearchChange(qSearch.toLowerCase() === urlModelParam.toLowerCase() ? "" : urlModelParam);
                onPageChange(1);
              }}
              className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                qSearch.toLowerCase() === urlModelParam.toLowerCase()
                  ? "border-blue-600 bg-blue-600 text-white"
                  : "border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
              }`}
            >
              {qSearch.toLowerCase() === urlModelParam.toLowerCase()
                ? `只看：${urlModelParam}`
                : `聚焦：${urlModelParam}`}
            </button>
          )}

          <select
            value={qLane}
            onChange={(e) => {
              onLaneChange(e.target.value);
              onPageChange(1);
            }}
            aria-label="筛选分组类型"
            className="min-h-[32px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <option value="all">全部分组类型</option>
            <option value="standard">仅常规主力线路</option>
            <option value="caveat">低价 / 特惠分组</option>
          </select>

          {availableQuoteChannels.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {availableQuoteChannels.map((tagId) => {
                const meta = CHANNEL_TAG_MAP[tagId];
                const active = quoteChannels.includes(tagId);
                return (
                  <button
                    key={tagId}
                    type="button"
                    onClick={() => onToggleChannel(tagId)}
                    title={meta ? `${meta.label}（点击切换该渠道筛选）` : tagId}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      active
                        ? "border-blue-600 bg-blue-600 text-white"
                        : "border-slate-200/90 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    {meta?.shortLabel || tagId}
                  </button>
                );
              })}
              {quoteChannels.length > 0 && (
                <button
                  type="button"
                  onClick={onClearChannels}
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                >
                  <X className="h-3 w-3" /> 清空
                </button>
              )}
            </div>
          )}
        </div>

        {quotesData && (
          <span className="shrink-0 text-[11.5px] text-slate-500 tnum dark:text-slate-400">
            共 {quotesData.pagination.total} 条 · 第 {quotesData.pagination.page}/{quotesData.pagination.totalPages} 页
          </span>
        )}
      </div>

      {/* Stale / Quota Amber Notice Strip */}
      {(modelPlazaQuotaDisplay ||
        (topupNote && /配额|未改|发卡|套餐/.test(topupNote)) ||
        isStaleSnapshot) && (
        <div className="flex items-start gap-2 border-b border-amber-200/75 bg-amber-50/70 px-3.5 py-2 text-[11.5px] text-amber-900 sm:px-4 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="space-y-0.5 leading-snug">
            {modelPlazaQuotaDisplay && (
              <div className="font-semibold">原站使用站内余额计价，以下报价已换算为人民币。</div>
            )}
            {topupNote && /配额|未改|发卡|套餐/.test(topupNote) && <div>计价口径：{topupNote}</div>}
            {isStaleSnapshot && (
              <div>当前快照已超 48 小时，可点击右上角「实时核对官网最新价」直连复核。</div>
            )}
          </div>
        </div>
      )}

      {/* Live Price Check Error / Result Strip */}
      {liveCheckErr && (
        <div className="border-b border-rose-200/80 bg-rose-50/80 px-3.5 py-2 text-xs text-rose-700 sm:px-4 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          实时核对未完成：{liveCheckErr}
        </div>
      )}

      {liveCheck && (
        <div
          className={`border-b text-xs ${
            liveCheck.wafBlocked || !liveCheck.reachable
              ? "border-amber-200/80 bg-amber-50/65 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200"
              : liveCheck.hasDrift
                ? "border-rose-200/80 bg-rose-50/65 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-200"
                : "border-emerald-200/80 bg-emerald-50/65 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-200"
          }`}
        >
          <div className="px-3.5 py-2.5 sm:px-4">
            <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
              <span>{liveCheck.summary}</span>
              <span className="font-mono text-[11px] font-normal opacity-80">
                核对时间 {formatRelativeTime(liveCheck.checkedAt)}
                {liveCheck.cached ? "（60s 内缓存）" : "（刚刚直连）"}
              </span>
            </div>
            {liveCheck.reachable && (
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] opacity-90 tnum">
                <span>实时公开模型：{liveCheck.live.modelCount ?? "—"} 款</span>
                <span>
                  折算比例：¥{liveCheck.live.effectiveTopupPrice ?? "—"}
                  {liveCheck.live.topupAdjustedFrom73 ? "（已修正未改默认 7.3 → 1:1 账面）" : ""}
                </span>
                {liveCheck.live.modelPlazaQuotaDisplay && <span className="font-semibold">原站以站内余额显示价格</span>}
              </div>
            )}
          </div>
          {liveCheck.live.samples.length > 0 && (
            <div className="grid grid-cols-1 gap-px border-t border-slate-200/70 bg-slate-200/70 sm:grid-cols-2 lg:grid-cols-3 dark:border-slate-800 dark:bg-slate-800 tnum">
              {liveCheck.live.samples.map((s) => {
                const liveCopyKey = `live:${s.model}:${s.group}`;
                const isCopied = copyState?.key === liveCopyKey && copyState.ok;
                return (
                  <div
                    key={`${s.model}-${s.group}`}
                    className="min-w-0 bg-white/95 px-3 py-2 text-[11px] text-slate-700 dark:bg-slate-900/95 dark:text-slate-200"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleCopy(liveCopyKey, s.model)}
                        title={`点击一键复制原站实时调用名：${s.model}`}
                        className="inline-flex min-w-0 items-center gap-1 truncate font-mono font-semibold hover:text-blue-600 dark:hover:text-blue-400"
                      >
                        <span className="truncate">{s.model}</span>
                        {isCopied ? (
                          <Check className="h-3 w-3 shrink-0 text-emerald-600" />
                        ) : (
                          <Copy className="h-2.5 w-2.5 shrink-0 opacity-65" />
                        )}
                      </button>
                      <Link
                        href={buildSiteSetupHref(s.model, s.model, s.group)}
                        className="shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-600 hover:text-white dark:bg-emerald-950/60 dark:text-emerald-300"
                      >
                        配客户端
                      </Link>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <span className="text-slate-500">
                        {s.group} ×{s.groupRatio}
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white">
                        {s.kind === "call"
                          ? `${fmtMoney(s.callCny)}/次`
                          : `${fmtMoney(s.inputCny)} / ${fmtMoney(s.outputCny)}`}
                      </span>
                    </div>
                    {s.quotaDisplayText && (
                      <div className="text-[10px] text-slate-400">原站显示：{s.quotaDisplayText}</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Main 2-Panel New-API Plaza Body */}
      <div className="flex flex-col lg:flex-row">
        {/* Left Vendor & Billing Sidebar */}
        {hasSidebar && (
          <aside
            aria-label="厂商与计费筛选"
            className="border-b border-slate-100 lg:w-[192px] lg:shrink-0 lg:border-b-0 lg:border-r dark:border-slate-800"
          >
            {/* Mobile / Tablet horizontal scrollable chip strip (< lg) */}
            <div className="space-y-1.5 px-3.5 py-2.5 lg:hidden">
              <div className="rp-no-scrollbar flex items-center gap-1.5 overflow-x-auto tnum">
                {visibleVendors.map((v) => {
                  const active = selectedVendor === v.id;
                  const count = vendorCounts[v.id];
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setSelectedVendor(v.id)}
                      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                        active
                          ? "border-blue-600 bg-blue-50 font-semibold text-blue-700 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-300"
                          : "border-slate-200/85 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                      }`}
                    >
                      {v.id !== "all" && (
                        <span className={`h-2 w-2 shrink-0 rounded-full ${v.dotCls}`} aria-hidden="true" />
                      )}
                      <span>{v.label}</span>
                      <span className="font-mono text-[10px] opacity-75">{count}</span>
                    </button>
                  );
                })}
              </div>
              {billingOptions.length > 2 && (
                <div className="rp-no-scrollbar flex items-center gap-1.5 overflow-x-auto tnum">
                  {billingOptions.map((b) => {
                    const active = selectedBilling === b.id;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => setSelectedBilling(b.id)}
                        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                          active
                            ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                            : "bg-slate-100/85 text-slate-600 hover:text-slate-900 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        <span>{b.label}</span>
                        <span className="font-mono text-[10px] opacity-75">{b.count}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              {showCrossPageVendorSearch && (
                <button
                  type="button"
                  onClick={() => {
                    onSearchChange(selectedVendorMeta.keyword);
                    setSelectedVendor("all");
                    onPageChange(1);
                  }}
                  className="inline-flex items-center text-[11px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
                >
                  当前页仅展示本页匹配 · 全站搜 &ldquo;{selectedVendorMeta.keyword}&rdquo; →
                </button>
              )}
            </div>

            {/* Desktop Vertical Sidebar (lg+) */}
            <div className="hidden space-y-4 p-3 lg:block tnum">
              <div>
                <div className="px-2 pb-1.5 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                  模型厂商
                </div>
                <div className="space-y-0.5">
                  {visibleVendors.map((v) => {
                    const active = selectedVendor === v.id;
                    const count = vendorCounts[v.id];
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => setSelectedVendor(v.id)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors ${
                          active
                            ? "bg-blue-50 font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                            : "font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-white"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${v.dotCls}`}
                            aria-hidden="true"
                          />
                          <span className="truncate">{v.label}</span>
                        </span>
                        <span
                          className={`shrink-0 rounded px-1.5 py-px font-mono text-[10.5px] ${
                            active
                              ? "bg-blue-100/90 text-blue-700 dark:bg-blue-900/70 dark:text-blue-200"
                              : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                          }`}
                        >
                          {count}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {showCrossPageVendorSearch && (
                  <button
                    type="button"
                    onClick={() => {
                      onSearchChange(selectedVendorMeta.keyword);
                      setSelectedVendor("all");
                      onPageChange(1);
                    }}
                    className="mt-2 block w-full rounded-lg border border-blue-200/80 bg-blue-50/60 px-2 py-1.5 text-left text-[11px] font-semibold text-blue-700 transition-colors hover:bg-blue-100/80 dark:border-blue-800/70 dark:bg-blue-950/40 dark:text-blue-300"
                  >
                    全站搜 &ldquo;{selectedVendorMeta.keyword}&rdquo; →
                  </button>
                )}
              </div>

              {billingOptions.length > 1 && (
                <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
                  <div className="px-2 pb-1.5 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                    计费方式
                  </div>
                  <div className="space-y-0.5">
                    {billingOptions.map((b) => {
                      const active = selectedBilling === b.id;
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => setSelectedBilling(b.id)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors ${
                            active
                              ? "bg-slate-900 font-semibold text-white dark:bg-slate-100 dark:text-slate-900"
                              : "font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-white"
                          }`}
                        >
                          <span>{b.label}</span>
                          <span
                            className={`rounded px-1.5 py-px font-mono text-[10.5px] ${
                              active
                                ? "bg-white/20 text-white dark:bg-slate-900/15 dark:text-slate-900"
                                : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                            }`}
                          >
                            {b.count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}

        {/* Right Main Content */}
        <div className="min-w-0 flex-1">
          {quotesLoading ? (
            <div className="py-12 text-center text-xs text-slate-400">正在加载模型广场报价…</div>
          ) : rows.length === 0 && groups.length > 0 && !qSearch ? (
            <div className="divide-y divide-slate-100 dark:divide-slate-800/80 tnum">
              <div className="flex items-start gap-2 bg-cyan-50/45 px-4 py-2.5 text-[11.5px] text-slate-700 dark:bg-cyan-950/25 dark:text-slate-300">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-600 dark:text-cyan-400" />
                <span>
                  该站未开启公开模型广场，以下为登录后实采分组倍率与平台清单（不推算单模型单价；不同站点基准价可能不同，具体单价请以站内控制台为准）。
                </span>
              </div>
              <div className="grid grid-cols-1 divide-y divide-slate-100 sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-3 dark:divide-slate-800/80">
                {(selectedGroupName
                  ? groups.filter((g) => g.name.trim().toLowerCase() === selectedGroupName.trim().toLowerCase())
                  : groups
                ).map((g) => (
                  <div
                    key={g.name}
                    className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:border-r dark:border-slate-800/80"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[12.5px] font-semibold text-slate-900 dark:text-slate-100">
                        {g.name}
                      </div>
                      {g.desc && (
                        <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                          {g.desc}
                        </div>
                      )}
                    </div>
                    <span className="shrink-0 rounded-md bg-cyan-50 px-2 py-0.5 font-mono text-[12px] font-bold text-cyan-800 ring-1 ring-cyan-200/80 dark:bg-cyan-950/60 dark:text-cyan-300 dark:ring-cyan-800/70">
                      ×{Number(g.ratio.toFixed(g.ratio < 1 ? 2 : 1))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : viewMode === "cards" ? (
            filteredCards.length > 0 ? (
              <div className="grid grid-cols-1 gap-3 p-3.5 sm:grid-cols-2 sm:p-4 xl:grid-cols-3 tnum">
                {filteredCards.map((card) => {
                  const vendorMeta = getVendorMeta(card.vendor);
                  const savedOfferUid = cardActiveGroupMap[card.slugKey];
                  const eligibleOffers =
                    selectedBilling === "all"
                      ? card.offers
                      : card.offers.filter((o) => matchesBillingMode(o.row, selectedBilling));
                  const activeItem =
                    eligibleOffers.find((o) => o.uid === savedOfferUid) ??
                    eligibleOffers[0] ??
                    card.offers[0]!;
                  const active = activeItem.row;
                  const rowRawModel = active.raw_model_name || active.rawModelName || null;
                  const copyModelId = rowRawModel || active.canonical;
                  const isAliasDiff =
                    Boolean(rowRawModel) && rowRawModel!.toLowerCase() !== active.canonical.toLowerCase();
                  const cardCopyKey = `card:${activeItem.uid}`;
                  const isCopied = copyState?.key === cardCopyKey && copyState.ok;
                  const isCopyFailed = copyState?.key === cardCopyKey && !copyState.ok;
                  const isFree = isQuoteRowFree(active);
                  const rowProtos = dedupeProtocols(active.protocols);
                  const keyBadge = renderModelKeyBadge(active.model_slug, active.canonical, active.group_name);
                  const perfBadge = renderModelPerfBadge(active.model_slug, active.canonical);
                  const isExpanded = expandedCardKey === card.slugKey;
                  const activeGroupMeta = groupByNameLower.get(active.group_name.trim().toLowerCase()) ?? null;
                  const groupNameCounts = new Map<string, number>();
                  for (const item of eligibleOffers) {
                    const gk = item.row.group_name.trim().toLowerCase();
                    groupNameCounts.set(gk, (groupNameCounts.get(gk) ?? 0) + 1);
                  }

                  return (
                    <article
                      key={card.slugKey}
                      className="flex min-w-0 flex-col justify-between rounded-xl border border-slate-200/85 bg-white p-3.5 transition-colors hover:border-blue-300/85 dark:border-slate-800 dark:bg-slate-900/90 dark:hover:border-slate-700"
                    >
                      <div className="min-w-0">
                        {/* 1. Top Row: Vendor Dot + Model Name + Copy + Billing Badge */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${vendorMeta.dotCls}`}
                              title={vendorMeta.label}
                              aria-hidden="true"
                            />
                            <Link
                              href={`/model/${encodeURIComponent(active.model_slug)}`}
                              title={active.canonical}
                              className="min-w-0 truncate font-mono text-[13px] font-bold leading-snug text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                            >
                              {active.canonical}
                            </Link>
                            <button
                              type="button"
                              onClick={() => void handleCopy(cardCopyKey, copyModelId)}
                              title={
                                isCopyFailed
                                  ? "复制失败，请手动复制"
                                  : isCopied
                                    ? `已复制：${copyModelId}`
                                    : `复制调用名：${copyModelId}`
                              }
                              aria-label={`复制调用名 ${copyModelId}`}
                              className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors ${
                                isCopied
                                  ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400"
                                  : isCopyFailed
                                    ? "bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400"
                                    : "text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                              }`}
                            >
                              {isCopied ? (
                                <Check className="h-3 w-3" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          </div>

                          <span
                            className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                              isFree
                                ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75"
                                : active.kind === "call"
                                  ? "bg-violet-50 text-violet-700 ring-1 ring-violet-200/80 dark:bg-violet-950/60 dark:text-violet-300 dark:ring-violet-800/75"
                                  : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                            }`}
                          >
                            {isFree ? "0元免费" : active.kind === "call" ? "按次" : "按量"}
                          </span>
                        </div>

                        {/* Optional Alias / Proof / Perf Subline (only when genuinely needed) */}
                        {(isAliasDiff || keyBadge || perfBadge) && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1">
                            {isAliasDiff && (
                              <span
                                title={`实际调用名：${copyModelId}`}
                                className="inline-flex max-w-full items-center truncate rounded bg-amber-50/90 px-1.5 py-px font-mono text-[10px] font-medium text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70"
                              >
                                调用名: {copyModelId}
                              </span>
                            )}
                            {keyBadge}
                            {perfBadge}
                          </div>
                        )}

                        {/* 2. Price Focal Block */}
                        <div className="mt-2.5">
                          {isFree ? (
                            <div className="font-mono text-[15px] font-bold leading-snug text-emerald-600 dark:text-emerald-400">
                              ¥0 免费
                            </div>
                          ) : rateGuarded ? (
                            <div
                              className="flex items-baseline gap-1.5"
                              title="该站充值汇率尚未核实，暂不折算人民币单价"
                            >
                              <span className="text-[14px] font-bold text-amber-700 dark:text-amber-300">
                                汇率待核
                              </span>
                              <span className="text-[11px] text-slate-400">以官网实付为准</span>
                            </div>
                          ) : active.kind === "call" ? (
                            <div className="flex items-baseline gap-1">
                              <span className="font-mono text-[15px] font-bold text-slate-950 dark:text-white">
                                {fmtMoney(active.call_cny)}
                              </span>
                              <span className="text-[11px] text-slate-400">/次</span>
                            </div>
                          ) : (
                            <>
                              <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                                <span className="inline-flex items-baseline gap-0.5">
                                  <span className="font-mono text-[15px] font-bold text-slate-950 dark:text-white">
                                    {fmtMoney(active.input_cny)}
                                  </span>
                                  <span className="text-[10.5px] font-medium text-slate-400">入</span>
                                </span>
                                <span className="text-slate-300 dark:text-slate-600">/</span>
                                <span className="inline-flex items-baseline gap-0.5">
                                  <span className="font-mono text-[15px] font-bold text-slate-950 dark:text-white">
                                    {fmtMoney(active.output_cny)}
                                  </span>
                                  <span className="text-[10.5px] font-medium text-slate-400">出</span>
                                </span>
                                <span className="text-[10.5px] text-slate-400">/百万</span>
                              </div>
                              {active.cache_cny != null && Number.isFinite(active.cache_cny) && (
                                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                  缓存{" "}
                                  <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                                    {fmtMoney(active.cache_cny)}
                                  </span>
                                </div>
                              )}
                            </>
                          )}
                        </div>

                        {/* 3. Group Selector Chips & Concise Protocols */}
                        <div className="mt-2.5 flex flex-wrap items-center gap-1">
                          {eligibleOffers.length > 1 ? (
                            (() => {
                              const maxChips = 5;
                              let chipOffers = eligibleOffers.slice(0, maxChips);
                              if (!chipOffers.some((o) => o.uid === activeItem.uid)) {
                                chipOffers = [...eligibleOffers.slice(0, maxChips - 1), activeItem];
                              }
                              const hiddenGroupCount = eligibleOffers.length - chipOffers.length;
                              return (
                                <>
                                  {chipOffers.map((item) => {
                                    const offer = item.row;
                                    const isCurrent = item.uid === activeItem.uid;
                                    const isDef = offer.group_name.trim().toLowerCase() === "default";
                                    const dupGroup =
                                      (groupNameCounts.get(offer.group_name.trim().toLowerCase()) ?? 0) > 1;
                                    const ratioLabel =
                                      offer.group_ratio != null &&
                                      Number.isFinite(offer.group_ratio) &&
                                      offer.group_ratio > 0
                                        ? `×${offer.group_ratio}`
                                        : "";
                                    const disambig = dupGroup
                                      ? offer.kind === "call"
                                        ? "按次"
                                        : offer.raw_model_name &&
                                            offer.raw_model_name.toLowerCase() !== offer.canonical.toLowerCase()
                                          ? offer.raw_model_name
                                          : ""
                                      : "";
                                    return (
                                      <button
                                        key={item.uid}
                                        type="button"
                                        onClick={() =>
                                          setCardActiveGroupMap((prev) => ({
                                            ...prev,
                                            [card.slugKey]: item.uid,
                                          }))
                                        }
                                        className={`inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium transition-colors ${
                                          isCurrent
                                            ? isDef
                                              ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                              : "border-blue-400 bg-blue-50 text-blue-700 dark:border-blue-600 dark:bg-blue-950/60 dark:text-blue-300"
                                            : "border-slate-200/85 bg-slate-50/70 text-slate-500 hover:border-slate-300 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-400 dark:hover:text-slate-200"
                                        }`}
                                      >
                                        <span className="max-w-[110px] truncate">{offer.group_name}</span>
                                        {!isDef && ratioLabel && (
                                          <span className="font-mono text-[9.5px] opacity-80">{ratioLabel}</span>
                                        )}
                                        {disambig && (
                                          <span className="max-w-[70px] truncate text-[9.5px] opacity-75">
                                            · {disambig}
                                          </span>
                                        )}
                                      </button>
                                    );
                                  })}
                                  {hiddenGroupCount > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedCardKey((prev) =>
                                          prev === card.slugKey ? null : card.slugKey,
                                        )
                                      }
                                      className="inline-flex items-center rounded-md border border-slate-200/85 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
                                    >
                                      +{hiddenGroupCount} 组
                                    </button>
                                  )}
                                </>
                              );
                            })()
                          ) : (
                            <span
                              className={`inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${
                                active.group_name.trim().toLowerCase() === "default"
                                  ? "bg-emerald-50/80 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/45 dark:text-emerald-300 dark:ring-emerald-800/70"
                                  : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                              }`}
                            >
                              <span className="max-w-[130px] truncate">{active.group_name || "default"}</span>
                              {active.group_name.trim().toLowerCase() !== "default" &&
                                active.group_ratio != null &&
                                Number.isFinite(active.group_ratio) &&
                                active.group_ratio > 0 && (
                                  <span className="font-mono text-[9.5px] opacity-75">×{active.group_ratio}</span>
                                )}
                            </span>
                          )}

                          {rowProtos.map((proto) => (
                            <span
                              key={proto.key}
                              title={proto.tip}
                              className={`inline-flex items-center rounded px-1.5 py-0.5 text-[9.5px] font-semibold leading-none ${proto.cls}`}
                            >
                              {proto.label}
                            </span>
                          ))}

                          <ChannelTagBadges
                            tags={active.channelTags}
                            max={2}
                            compact
                            activeTags={quoteChannels}
                            onTagClick={onToggleChannel}
                          />
                        </div>
                      </div>

                      {/* 4. Bottom Action Row + Compact Inline Details */}
                      <div>
                        <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-100 pt-2 dark:border-slate-800">
                          <div className="flex items-center gap-1.5">
                            <Link
                              href={buildSiteSetupHref(active.model_slug, copyModelId, active.group_name)}
                              title={`带入 ${stationName} + ${copyModelId} 配置客户端`}
                              className="inline-flex items-center gap-1 rounded-md bg-emerald-50/85 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:bg-emerald-950/55 dark:text-emerald-300 dark:hover:bg-emerald-600 dark:hover:text-white"
                            >
                              <Wrench className="h-2.5 w-2.5" />
                              <span>配端</span>
                            </Link>
                            <Link
                              href={buildSitePlaygroundHref(active.model_slug, copyModelId, active.group_name)}
                              title={`带入 ${stationName} (${active.group_name}) 到实测沙盒`}
                              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-blue-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-blue-400"
                            >
                              <FlaskConical className="h-2.5 w-2.5" />
                              <span>实测</span>
                            </Link>
                          </div>

                          <button
                            type="button"
                            onClick={() => setExpandedCardKey((prev) => (prev === card.slugKey ? null : card.slugKey))}
                            aria-expanded={isExpanded}
                            className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                          >
                            <span>{isExpanded ? "收起" : "详情"}</span>
                            {isExpanded ? (
                              <ChevronUp className="h-3 w-3" />
                            ) : (
                              <ChevronDown className="h-3 w-3" />
                            )}
                          </button>
                        </div>

                        {isExpanded && (
                          <div className="mt-2 space-y-1.5 border-t border-slate-100 pt-2 text-[11px] text-slate-600 dark:border-slate-800 dark:text-slate-300">
                            {!rateGuarded && !isFree && (active.savings_pct != null || active.monthly_cny != null) && (
                              <div className="flex flex-wrap items-center justify-between gap-1">
                                {active.savings_pct != null && Number.isFinite(active.savings_pct) && (
                                  <span
                                    className={
                                      active.savings_pct > 0
                                        ? "font-semibold text-emerald-700 dark:text-emerald-400"
                                        : "text-slate-500 dark:text-slate-400"
                                    }
                                  >
                                    {active.savings_pct > 0
                                      ? `较官网省 ${Math.round(active.savings_pct)}%`
                                      : active.savings_pct === 0
                                        ? "与官网同价"
                                        : `较官网高 ${Math.abs(Math.round(active.savings_pct))}%`}
                                  </span>
                                )}
                                {active.monthly_cny != null && active.monthly_cny > 0 && (
                                  <span className="text-slate-500 dark:text-slate-400">
                                    常规月估 <strong className="font-mono text-slate-800 dark:text-slate-100">{fmtMoney(active.monthly_cny)}</strong>
                                  </span>
                                )}
                              </div>
                            )}

                            {eligibleOffers.length > 1 && (
                              <div className="space-y-1 border-t border-slate-100 pt-1.5 dark:border-slate-800">
                                <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
                                  各分组报价对比
                                </div>
                                {eligibleOffers.map((item) => {
                                  const o = item.row;
                                  const isCur = item.uid === activeItem.uid;
                                  const oFree = isQuoteRowFree(o);
                                  return (
                                    <button
                                      key={item.uid}
                                      type="button"
                                      onClick={() =>
                                        setCardActiveGroupMap((prev) => ({
                                          ...prev,
                                          [card.slugKey]: item.uid,
                                        }))
                                      }
                                      className={`flex w-full items-center justify-between gap-2 rounded px-1 py-0.5 text-left text-[10.5px] transition-colors ${
                                        isCur
                                          ? "bg-blue-50/80 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
                                          : "hover:bg-slate-50 dark:hover:bg-slate-800/70"
                                      }`}
                                    >
                                      <span className="truncate font-mono text-slate-700 dark:text-slate-200">
                                        {o.group_name}
                                        {o.group_ratio > 0 ? ` ×${o.group_ratio}` : ""}
                                        {o.kind === "call" ? " (按次)" : ""}
                                      </span>
                                      <span className="shrink-0 font-mono font-semibold text-slate-900 dark:text-white">
                                        {oFree
                                          ? "¥0 免费"
                                          : rateGuarded
                                            ? "汇率待核"
                                            : o.kind === "call"
                                              ? `${fmtMoney(o.call_cny)}/次`
                                              : `${fmtMoney(o.input_cny)} / ${fmtMoney(o.output_cny)}`}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}

                            {activeGroupMeta?.desc && (
                              <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                                分组说明：{activeGroupMeta.desc}
                              </div>
                            )}
                            {activeGroupMeta?.caveats && activeGroupMeta.caveats.length > 0 && (
                              <div className="text-[10.5px] font-medium text-amber-800 dark:text-amber-300">
                                留意：{activeGroupMeta.caveats.join("；")}
                              </div>
                            )}
                            {renderCardDetailNotes && renderCardDetailNotes(active)}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="py-10 text-center text-xs text-slate-400">
                <V3EmptyState title="当前筛选条件下暂无匹配模型报价" />
                {(selectedVendor !== "all" || selectedBilling !== "all" || quoteChannels.length > 0) && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedVendor("all");
                      setSelectedBilling("all");
                      onClearChannels();
                    }}
                    className="mt-2 inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                  >
                    清空筛选条件
                  </button>
                )}
              </div>
            )
          ) : /* Compact Table View */ filteredRows.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs tnum">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/40 text-slate-500 dark:border-slate-800 dark:bg-slate-950/25">
                    <th className="py-2 pl-4 pr-3 font-medium">模型</th>
                    <th className="px-3 py-2 font-medium">分组</th>
                    <th className="px-3 py-2 text-right font-medium">单价</th>
                    <th className="px-3 py-2 text-right font-medium">缓存读</th>
                    <th className="py-2 pl-3 pr-4 text-right font-medium whitespace-nowrap">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {filteredRows.map(({ uid, row: r }) => {
                    const rowRawModel = r.raw_model_name || r.rawModelName || null;
                    const copyModelId = rowRawModel || r.canonical;
                    const isAliasDiff =
                      Boolean(rowRawModel) && rowRawModel!.toLowerCase() !== r.canonical.toLowerCase();
                    const rowKey = `tbl:${uid}`;
                    const isCopied = copyState?.key === rowKey && copyState.ok;
                    const isFree = isQuoteRowFree(r);
                    const vendorMeta = getVendorMeta(classifyModelVendor(r));
                    const rowProtos = dedupeProtocols(r.protocols);
                    const isRowExpanded = expandedTableKey === rowKey;
                    const isDef = r.group_name.trim().toLowerCase() === "default";

                    return (
                      <Fragment key={rowKey}>
                        <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
                          <td className="py-2.5 pl-4 pr-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${vendorMeta.dotCls}`}
                                aria-hidden="true"
                              />
                              <Link
                                href={`/model/${encodeURIComponent(r.model_slug)}`}
                                className="font-mono font-semibold text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                              >
                                {r.canonical}
                              </Link>
                              <button
                                type="button"
                                onClick={() => void handleCopy(rowKey, copyModelId)}
                                title={isCopied ? `已复制：${copyModelId}` : `复制调用名：${copyModelId}`}
                                aria-label={`复制调用名 ${copyModelId}`}
                                className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors ${
                                  isCopied
                                    ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400"
                                    : "text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                                }`}
                              >
                                {isCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                              </button>
                              {isAliasDiff && (
                                <span
                                  className="inline-flex max-w-[190px] truncate rounded bg-amber-50/90 px-1.5 py-px font-mono text-[10px] font-medium text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70"
                                  title={`实际调用名：${copyModelId}`}
                                >
                                  调用名: {copyModelId}
                                </span>
                              )}
                              {renderModelKeyBadge(r.model_slug, r.canonical, r.group_name)}
                              {renderModelPerfBadge(r.model_slug, r.canonical)}
                            </div>
                            {rowProtos.length > 0 && (
                              <div className="mt-1 flex flex-wrap items-center gap-1 pl-3.5">
                                {rowProtos.map((proto) => (
                                  <span
                                    key={proto.key}
                                    title={proto.tip}
                                    className={`inline-flex items-center rounded px-1 py-px text-[9.5px] font-semibold leading-tight ${proto.cls}`}
                                  >
                                    {proto.label}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-1">
                              <span
                                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ${
                                  isDef
                                    ? "bg-emerald-50/80 text-emerald-700 dark:bg-emerald-950/45 dark:text-emerald-300"
                                    : r.lane === "caveat"
                                      ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                                      : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                                }`}
                              >
                                <span>{r.group_name || "default"}</span>
                                {!isDef && r.group_ratio > 0 && (
                                  <span className="font-mono text-[10px] opacity-75">×{r.group_ratio}</span>
                                )}
                              </span>
                              <ChannelTagBadges
                                tags={r.channelTags}
                                max={2}
                                compact
                                activeTags={quoteChannels}
                                onTagClick={onToggleChannel}
                              />
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono whitespace-nowrap">
                            {isFree ? (
                              <span className="font-bold text-emerald-600 dark:text-emerald-400">¥0 免费</span>
                            ) : rateGuarded ? (
                              <span className="font-semibold text-amber-700 dark:text-amber-300">汇率待核</span>
                            ) : r.kind === "call" ? (
                              <span>
                                <strong className="font-bold text-slate-900 dark:text-white">
                                  {fmtMoney(r.call_cny)}
                                </strong>
                                <span className="ml-0.5 text-[10.5px] text-slate-400">/次</span>
                              </span>
                            ) : (
                              <span>
                                <strong className="font-bold text-slate-900 dark:text-white">
                                  {fmtMoney(r.input_cny)}
                                </strong>
                                <span className="mx-1 text-slate-300 dark:text-slate-600">/</span>
                                <strong className="font-bold text-slate-900 dark:text-white">
                                  {fmtMoney(r.output_cny)}
                                </strong>
                                <span className="ml-1 text-[10px] text-slate-400">/百万</span>
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono whitespace-nowrap text-slate-500">
                            {r.cache_cny != null && !rateGuarded ? fmtMoney(r.cache_cny) : "—"}
                          </td>
                          <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1">
                              <Link
                                href={buildSiteSetupHref(r.model_slug, copyModelId, r.group_name)}
                                className="inline-flex items-center gap-0.5 rounded-md border border-emerald-200/90 bg-emerald-50/75 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/55 dark:text-emerald-300"
                              >
                                <Wrench className="h-2.5 w-2.5" /> 配端
                              </Link>
                              <Link
                                href={buildSitePlaygroundHref(r.model_slug, copyModelId, r.group_name)}
                                className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                              >
                                <FlaskConical className="h-2.5 w-2.5" /> 实测
                              </Link>
                              <button
                                type="button"
                                onClick={() => setExpandedTableKey((prev) => (prev === rowKey ? null : rowKey))}
                                aria-expanded={isRowExpanded}
                                className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                              >
                                {isRowExpanded ? (
                                  <>
                                    收起 <ChevronUp className="h-2.5 w-2.5" />
                                  </>
                                ) : (
                                  <>
                                    详情 <ChevronDown className="h-2.5 w-2.5" />
                                  </>
                                )}
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isRowExpanded && (
                          <tr>
                            <td colSpan={5} className="p-0">
                              {renderQuoteExpandedPanel(r, rowProtos, copyModelId, isAliasDiff)}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="py-10 text-center text-xs text-slate-400">
              <V3EmptyState title="当前筛选条件下暂无匹配模型报价" />
              {(selectedVendor !== "all" || selectedBilling !== "all" || quoteChannels.length > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedVendor("all");
                    setSelectedBilling("all");
                    onClearChannels();
                  }}
                  className="mt-2 inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                >
                  清空筛选条件
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Pagination Controls */}
      {quotesData && quotesData.pagination.totalPages > 1 && (
        <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-3.5 py-2.5 sm:justify-end sm:px-4 dark:border-slate-800">
          <button
            type="button"
            disabled={qPage <= 1}
            onClick={() => onPageChange(Math.max(1, qPage - 1))}
            className="min-h-[34px] rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 sm:min-h-0 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            上一页
          </button>
          <span className="text-xs text-slate-500 tnum">
            {quotesData.pagination.page} / {quotesData.pagination.totalPages}
          </span>
          <button
            type="button"
            disabled={qPage >= quotesData.pagination.totalPages}
            onClick={() => onPageChange(qPage + 1)}
            className="min-h-[34px] rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 sm:min-h-0 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            下一页
          </button>
        </div>
      )}
    </section>
  );
}
