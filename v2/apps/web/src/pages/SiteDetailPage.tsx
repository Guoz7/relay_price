import { Fragment, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams, useSearch } from "wouter";
import {
  AlertTriangle,
  ArrowUpRight,
  Building2,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileCheck2,
  FlaskConical,
  Info,
  KeyRound,
  MessageSquare,
  RefreshCw,
  Scale,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Star,
  Unlock,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import {
  CHANNEL_TAG_MAP,
  computeHiddenCosts,
  fmtAgeShort,
  fmtDiscountZh,
  fmtMoney,
  fmtRank,
  fmtSecZh,
  formatRelativeTime,
  getSelfOperatedProfile,
  isSelfOperatedDomain,
  PRICE_ZONE_META,
  type ChannelTagId,
} from "@relay/shared";
import { PartnerTierBadge } from "../components/PartnerTierBadge";
import { resolvePartnerTier } from "../lib/partnerTier";
import {
  ApiError,
  fetchSiteDetail,
  fetchSiteHistory,
  fetchSiteLivePriceCheck,
  fetchSiteQuotes,
  fetchSiteReviews,
  getCachedReveal,
  isMaskedDomain,
  postSiteReview,
  revealSite,
  type RevealSiteResponse,
  type SiteLivePriceCheckResponse,
  type SteadyAlternative,
} from "../lib/api";
import { appStore, isSiteSavedInVault, useAppStore, type WorkspaceQuoteContext } from "../lib/store";
import { buildSelfOpUrl } from "../lib/utm";
import { usePageSeo } from "../lib/usePageSeo";
import { ChannelTagBadges } from "../components/ChannelTagBadges";
import { SevenGateDetailCard } from "../components/SevenGateStrip";
import {
  SiteCommunityTelemetryCard,
  SiteLoginStabilityBanner,
  type Evidence,
  type SiteVerifItem,
} from "../components/SiteCommunityTelemetryCard";
import { SiteHistoryCharts } from "../components/SiteHistoryCharts";
import { ShareCardModal } from "../components/ShareCardModal";
import { SiteShotArchiveCard } from "../components/SiteShotArchiveCard";
import type { SiteHealthSourceTag } from "../lib/shareCardCanvas";
import { AuthenticityShieldPill, resolveAuthenticityShield } from "../components/StabilityMeter";
import { getUnifiedRating } from "../components/StationIdentity";
import {
  CHECKIN_TIP,
  fmtSiteWeekTokens,
  fmtTokenShort,
  hasDailyCheckin,
  signupBonusFacts,
  SITE_WEEK_TOKENS_TIP,
} from "../components/StationZeroOpenDossier";
import { V3PageHeader, V3SectionHeader, V3SegmentedControl, V3EmptyState } from "../components/V3Primitives";
import {
  ScoreRingGauge,
  SevenDimSparkBars,
  LatencyBadge,
  OfficialPriceScaleBar,
  HeartbeatBarChart,
} from "../components/MarketDataVisuals";
import { formatRateUpdatedShort, isRateGuarded } from "../components/PriceDisplay";
import { PaymentMethodBadges } from "../components/PaymentMethodIcons";

type SectionId = "sec-dossier" | "sec-quotes" | "sec-evidence" | "sec-history";

interface PublicVerificationLayers {
  tier: "T0" | "T1" | "T2" | "T3" | "T4";
  tierLevel: number;
  tierLabel: string;
  deliveryVerdict: "enterprise_ready" | "partial_verified" | "veto_rejected" | "untested";
  deliveryScore: number;
  deliveryMaxScore: number;
  vetoReasons: string[];
  headline: string;
  blindspots: string[];
  clusterSize: number;
  layers: {
    t0: { done: boolean; summary: string };
    t1: { done: boolean; summary: string };
    t2: { done: boolean; summary: string };
    t3: { done: boolean; summary: string };
  };
  metrics: {
    antiDowngradeStatus: string | null;
    antiDowngradeModel: string | null;
    antiDowngradeReason: string | null;
    maxConcurrencyPassed: number | null;
    measuredAggTps: number | null;
    measuredTpm: number | null;
    rateLimit429At: number | null;
    billingRatio: number | null;
    billingStatus: string | null;
    peakRate: number | null;
    uptime30d: number | null;
    context32kOk: boolean | null;
    cacheHitVerified: boolean | null;
    effectiveTopupRate: number | null;
  };
}

function fmtPublicTpm(tpm: number): string {
  if (tpm >= 1_000_000) return `${(tpm / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M TPM`;
  if (tpm >= 10_000) return `${Math.round(tpm / 1_000)}K TPM`;
  if (tpm >= 1_000) return `${(tpm / 1_000).toFixed(1).replace(/\.0$/, "")}K TPM`;
  return `${Math.round(tpm)} TPM`;
}

function resolvePublicDepthBadge(vl: PublicVerificationLayers): { label: string; cls: string } {
  if (vl.tier === "T3" || vl.tier === "T4") {
    return {
      label: "已过实充深测",
      cls: "border-emerald-200/85 bg-emerald-50/85 text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/60 dark:text-emerald-300",
    };
  }
  if (vl.tier === "T2") {
    return vl.deliveryVerdict === "enterprise_ready"
      ? {
          label: "已过实压验真",
          cls: "border-emerald-200/85 bg-emerald-50/85 text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/60 dark:text-emerald-300",
        }
      : {
          label: "已过实压验真",
          cls: "border-blue-200/85 bg-blue-50/85 text-blue-700 dark:border-blue-800/75 dark:bg-blue-950/60 dark:text-blue-300",
        };
  }
  if (vl.tier === "T1") {
    return {
      label: "已登后台核验",
      cls: "border-blue-200/85 bg-blue-50/85 text-blue-700 dark:border-blue-800/75 dark:bg-blue-950/60 dark:text-blue-300",
    };
  }
  return {
    label: "公开基线",
    cls: "border-slate-200/85 bg-slate-50/85 text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300",
  };
}

function ReferencePrice({ pct, guarded = false }: { pct: number | null | undefined; guarded?: boolean }) {
  if (guarded) return <span className="text-xs font-semibold text-amber-700 dark:text-amber-300">汇率待核</span>;
  return pct != null && Number.isFinite(pct) && pct >= 0 ? (
    <OfficialPriceScaleBar compact fold={pct / 10} isFree={pct === 0} />
  ) : (
    <span className="text-slate-400">—</span>
  );
}

const PAY_METHOD_ZH: Record<string, string> = {
  alipay: "支付宝",
  ali: "支付宝",
  zfb: "支付宝",
  "支付宝": "支付宝",
  wechat: "微信",
  wechat_pay: "微信",
  wxpay: "微信",
  weixin: "微信",
  wx: "微信",
  "微信": "微信",
  "微信支付": "微信",
  card_shop: "发卡网",
  "发卡网": "发卡网",
  "发卡网兑换码": "发卡网",
  redeem: "兑换码",
  exchange_code: "兑换码",
  cdk: "兑换码",
  "兑换码": "兑换码",
  "兑换码充值": "兑换码",
  card: "银行卡",
  credit_card: "银行卡",
  "银行卡": "银行卡",
  "银行卡 / 信用卡": "银行卡",
  unionpay: "银联云闪付",
  "银联": "银联云闪付",
  stripe: "Stripe",
  "银行卡 / Stripe": "Stripe",
  usdt: "USDT",
  crypto: "USDT",
  "加密货币": "USDT",
  "加密货币 USDT": "USDT",
  paypal: "PayPal",
  "国际 PayPal": "PayPal",
  applepay: "Apple Pay",
  apple_pay: "Apple Pay",
  bank_transfer: "银行转账",
  "银行转账": "银行转账",
  epay: "易支付",
  "易支付": "易支付",
  online: "在线充值",
  topup: "在线充值",
  "在线充值": "在线充值",
};

const PAY_METHOD_PRIORITY: Record<string, number> = {
  "支付宝": 1,
  "微信": 2,
  "发卡网": 3,
  "兑换码": 4,
  "银行卡": 5,
  Stripe: 6,
  USDT: 7,
  PayPal: 8,
  "银行转账": 9,
  "易支付": 10,
  "银联云闪付": 11,
  "Apple Pay": 12,
  "在线充值": 20,
};

function translatePayMethods(rawList: unknown): string[] {
  if (!Array.isArray(rawList)) return [];
  const out: string[] = [];
  for (const item of rawList) {
    const raw = String(item || "").trim();
    if (!raw) continue;
    const label = PAY_METHOD_ZH[raw.toLowerCase()] || PAY_METHOD_ZH[raw] || raw;
    if (!out.includes(label)) out.push(label);
  }
  out.sort((a, b) => (PAY_METHOD_PRIORITY[a] ?? 15) - (PAY_METHOD_PRIORITY[b] ?? 15));
  return out;
}

const LOGIN_METHOD_ZH: Record<string, string> = {
  email: "邮箱注册",
  "邮箱": "邮箱注册",
  "邮箱注册": "邮箱注册",
  github: "GitHub",
  "github 登录": "GitHub",
  linuxdo: "LinuxDo",
  "linux.do": "LinuxDo",
  "linuxdo 登录": "LinuxDo",
  google: "Google",
  "google 登录": "Google",
  wechat: "微信",
  wx: "微信",
  "微信": "微信",
  "微信登录": "微信",
  telegram: "Telegram",
  tg: "Telegram",
  discord: "Discord",
  "discord 登录": "Discord",
  passkey: "通行密钥",
  oidc: "第三方 SSO",
  sso: "第三方 SSO",
  oauth: "第三方 SSO",
  invite: "邀请码",
  invite_code: "邀请码",
  "邀请码": "邀请码",
};

const LOGIN_METHOD_PRIORITY: Record<string, number> = {
  "邮箱注册": 1,
  GitHub: 2,
  LinuxDo: 3,
  Google: 4,
  "微信": 5,
  Telegram: 6,
  Discord: 7,
  "通行密钥": 8,
  "第三方 SSO": 9,
  "邀请码": 10,
};

function translateLoginMethods(rawList: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(rawList)) return [];
  const out: string[] = [];
  for (const item of rawList) {
    const raw = String(item || "").trim();
    if (!raw) continue;
    const label = LOGIN_METHOD_ZH[raw.toLowerCase()] || LOGIN_METHOD_ZH[raw] || raw;
    if (!out.includes(label)) out.push(label);
  }
  out.sort((a, b) => (LOGIN_METHOD_PRIORITY[a] ?? 15) - (LOGIN_METHOD_PRIORITY[b] ?? 15));
  return out;
}

const usdCreditFmt = new Intl.NumberFormat("en-US", {
  maximumSignificantDigits: 6,
  useGrouping: false,
});

const POLICY_REDLINE_ZH: Record<string, string> = {
  ban_jailbreak: "禁破甲/越狱（违规封号）",
  ban_reverse: "禁逆向/蒸馏",
  ban_shared_key: "禁多人共享/转卖",
  geo_restricted: "限制大陆直连",
  quota_expiry: "额度/卡密有有效期",
  no_refund: "充值/封号不退款",
  long_context_surcharge: "长上下文阶梯加价",
};

const POLICY_PERK_ZH: Record<string, { label: string; tone: "emerald" | "blue" }> = {
  tavern_friendly: { label: "支持酒馆/角色扮演", tone: "emerald" },
  invoice_ready: { label: "支持开票/对公", tone: "emerald" },
  cache_claimed: { label: "站方声明支持缓存", tone: "blue" },
  agency_wholesale: { label: "支持大额批发/代理", tone: "blue" },
};

const CLUSTER_SIGNAL_ZH: Record<string, string> = {
  qq: "同客服群",
  shop: "同发卡站",
  wechat: "同微信",
  telegram: "同 TG",
  pricing: "同源价表",
  notice: "同公告",
};

const VERIF_SRC_LABELS: Record<string, string> = {
  agentied: "本站探针实测",
  tokenscanai: "TokenAPI Scan 红黑榜",
  relaypulse: "RelayPulse 真Token拨测",
  chunduai: "纯度AI 验真榜",
  aisuce: "Ai速测 评测榜",
  apijiance: "绿光API检测",
  welfare_hub: "公益站 6h 巡检",
  hvoyai: "HvoyAI 禾维实测",
  aiapipk: "AIAPIPK 盲测",
  routerhubs: "RouterHubs 监测",
  helpaio: "HelpAIO 实测",
  veridrop: "Veridrop 检测",
};

const VERIF_VERDICT_ZH: Record<string, { label: string; cls: string }> = {
  authentic: {
    label: "验真通过",
    cls: "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/55 dark:text-emerald-300",
  },
  verified_live: {
    label: "实测可用",
    cls: "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/55 dark:text-emerald-300",
  },
  pass: {
    label: "通过",
    cls: "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/55 dark:text-emerald-300",
  },
  fake: {
    label: "疑似套壳",
    cls: "border-rose-200/85 bg-rose-50/85 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/55 dark:text-rose-300",
  },
  downgraded: {
    label: "疑似降智",
    cls: "border-rose-200/85 bg-rose-50/85 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/55 dark:text-rose-300",
  },
  suspect: {
    label: "存疑",
    cls: "border-amber-200/85 bg-amber-50/85 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300",
  },
  fail: {
    label: "未通过",
    cls: "border-rose-200/85 bg-rose-50/85 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/55 dark:text-rose-300",
  },
  failed: {
    label: "未通过",
    cls: "border-rose-200/85 bg-rose-50/85 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/55 dark:text-rose-300",
  },
};

function fmtShortMonthDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const trimmed = iso.trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (isoMatch) return `${isoMatch[2]}-${isoMatch[3]}`;
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) return null;
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}-${dd}`;
}

function fmtRateCompact(rate: number): string {
  return Number.isInteger(rate) ? String(rate) : String(Number(rate.toFixed(1)));
}

function normalizeTokenPath(raw: string | null | undefined): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "/console/token";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (withSlash.startsWith("//") || /\s/.test(withSlash)) return "/console/token";
  return withSlash;
}

function safeExternalUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw || "").trim();
  if (!trimmed || isMaskedDomain(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const host = u.hostname.trim().toLowerCase();
    if (!host || isMaskedDomain(host) || host.startsWith("rp_")) return null;
    return u.toString();
  } catch {
    return null;
  }
}

async function copyTextStrict(txt: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(txt);
      return true;
    } catch {
      // fall through to execCommand fallback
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

function formatCnyQuotaAmount(rawVal: unknown, unitCnyRate: number): string | null {
  if (rawVal == null) return null;
  if (typeof rawVal === "number" && Number.isFinite(rawVal) && rawVal > 0) {
    return `约 ¥${Number((rawVal * unitCnyRate).toFixed(2))}`;
  }
  const txt = String(rawVal).trim();
  if (!txt) return null;
  if (txt.startsWith("$")) {
    const num = Number(txt.slice(1).trim());
    if (Number.isFinite(num) && num > 0) {
      return `约 ¥${Number((num * unitCnyRate).toFixed(2))}`;
    }
    return `约 ¥${txt.slice(1).trim()}`;
  }
  if (/^\d+(\.\d+)?$/.test(txt)) {
    const num = Number(txt);
    if (Number.isFinite(num) && num > 0) {
      return `约 ¥${Number((num * unitCnyRate).toFixed(2))}`;
    }
  }
  return txt.replace(/\$/g, "¥");
}

function parseMinTopupCny(rawVal: unknown, unitCnyRate: number): number | null {
  if (rawVal == null) return null;
  if (typeof rawVal === "number" && Number.isFinite(rawVal) && rawVal > 0) {
    return Number((rawVal * unitCnyRate).toFixed(2));
  }
  const txt = String(rawVal).trim();
  if (!txt) return null;
  if (txt.startsWith("$")) {
    const num = Number(txt.slice(1).trim());
    if (Number.isFinite(num) && num > 0) return Number((num * unitCnyRate).toFixed(2));
  }
  const isRmb = /[¥￥元]/.test(txt);
  const cleaned = txt.replace(/^[¥￥]/, "").replace(/元$/, "").trim();
  if (/^\d+(\.\d+)?$/.test(cleaned)) {
    const num = Number(cleaned);
    if (Number.isFinite(num) && num > 0) {
      return Number((isRmb ? num : num * unitCnyRate).toFixed(2));
    }
  }
  return null;
}

function normalizeSiteProtocolChip(proto: string): { key: string; label: string; cls: string; tip: string } {
  const low = proto.trim().toLowerCase();
  if (low === "responses" || low === "openai_responses") {
    return {
      key: "responses",
      label: "Responses",
      cls: "bg-violet-50 text-violet-700 ring-1 ring-violet-200/80 dark:bg-violet-950/60 dark:text-violet-300 dark:ring-violet-800/75",
      tip: "支持 OpenAI /v1/responses 协议（Codex CLI 等客户端需要）",
    };
  }
  if (low === "anthropic" || low === "claude" || low === "claude/anthropic") {
    return {
      key: "anthropic",
      label: "Claude/Anthropic",
      cls: "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/80 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800/75",
      tip: "支持 Anthropic /v1/messages 原生协议（Claude Code 需要）",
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
      key: "chat",
      label: "Chat",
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

function resolveSelfOpProfile(domain: string | null | undefined) {
  return getSelfOperatedProfile(domain);
}

export function SiteDetailPage() {
  const params = useParams<{ domain: string }>();
  const [location] = useLocation();
  const searchStr = useSearch();
  const searchQs = new URLSearchParams(searchStr);
  const urlModelParam = (searchQs.get("model") || "").trim();
  const urlGroupParam = (searchQs.get("group") || "").trim();
  const refParam = (searchQs.get("ref") || "").trim().toLowerCase();
  const viewParam = (searchQs.get("view") || "").trim().toLowerCase();
  const isBadgeDossierMode = refParam === "badge" || viewParam === "dossier";
  const decodedParam = decodeURIComponent(params.domain || "").trim();
  const rawParam = decodedParam.startsWith("rp_") ? decodedParam : decodedParam.toLowerCase();
  const { compare, siteTokenMap, authToken, authUnlocked, authUser, vaultOwner, vault, companionExtVersion } =
    useAppStore();
  const qc = useQueryClient();

  const [activeSection, setActiveSection] = useState<SectionId>("sec-dossier");
  const [setupClientTab, setSetupClientTab] = useState<"gui" | "cli">("gui");
  const [selectedGroupName, setSelectedGroupName] = useState<string | null>(urlGroupParam || null);
  const [groupsExpanded, setGroupsExpanded] = useState(false);
  const [perfModelsExpanded, setPerfModelsExpanded] = useState(false);
  const [verifsExpanded, setVerifsExpanded] = useState(false);
  const [qSearch, setQSearch] = useState("");
  const [qLane, setQLane] = useState("all");
  const [quoteChannels, setQuoteChannels] = useState<ChannelTagId[]>([]);
  const [qPage, setQPage] = useState(1);
  const [expandedQuoteKey, setExpandedQuoteKey] = useState<string | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<string | null>(null);
  const [quickKeyOpen, setQuickKeyOpen] = useState(false);
  const [quickKeyInput, setQuickKeyInput] = useState("");
  const [quickKeyVisible, setQuickKeyVisible] = useState(false);
  const [quickKeyGroup, setQuickKeyGroup] = useState<string>(urlGroupParam || "");
  const [quickKeyMsg, setQuickKeyMsg] = useState<{ tone: "error" | "info"; text: string } | null>(null);
  const [quickKeyBusy, setQuickKeyBusy] = useState(false);
  const [noticeExpanded, setNoticeExpanded] = useState(false);
  const [contactCopyState, setContactCopyState] = useState<{ key: string; ok: boolean } | null>(null);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDetailsElement>(null);

  const [revealed, setRevealed] = useState<RevealSiteResponse | null>(() =>
    rawParam ? getCachedReveal(rawParam) : null,
  );
  const [revealing, setRevealing] = useState(false);
  const [revealErr, setRevealErr] = useState("");
  const [liveCheck, setLiveCheck] = useState<SiteLivePriceCheckResponse | null>(null);
  const [liveChecking, setLiveChecking] = useState(false);
  const [liveCheckErr, setLiveCheckErr] = useState("");

  // Review form state
  const [rating, setRating] = useState(5);
  const [authorLabel, setAuthorLabel] = useState("");
  const [comment, setComment] = useState("");

  const detailQ = useQuery({
    queryKey: ["site-detail", rawParam, Boolean(authToken)],
    queryFn: () => fetchSiteDetail(rawParam),
    enabled: !!rawParam,
  });

  const stationToken = detailQ.data?.ok ? detailQ.data.station.siteToken : undefined;

  const seoStation = detailQ.data?.ok ? detailQ.data.station : null;
  const seoStationName = seoStation?.name?.trim() || rawParam || "AI API 中转站";
  const seoDomain = seoStation?.domain || rawParam;
  const seoIsRawSitePath = location.startsWith("/site/");
  const seoNormalizedParam = rawParam.startsWith("rp_") ? rawParam : rawParam.trim().toLowerCase();
  const seoCanonicalSlug = seoNormalizedParam || seoStation?.siteToken || stationToken || "";
  usePageSeo({
    title: seoStation
      ? `${seoStationName} (${seoDomain}) 中转站怎么样？价格、稳定性与验真档案 | 中转雷达`
      : `${seoStationName} 中转站怎么样？价格、稳定性与验真档案 | 中转雷达`,
    description: seoStation
      ? `${seoStation.name} AI API 中转站档案：综合评分 ${seoStation.grade} 级 ${seoStation.score.toFixed(1)} 分，${
          seoStation.uptime30d != null
            ? `近 30 天在线率 ${Math.round(seoStation.uptime30d)}%`
            : "近 30 天在线率监测中"
        }，${fmtDiscountZh(seoStation.offPct)}；查看各模型每百万 Token 输入、输出与缓存公开单价、渠道来源标签及独立 Key 验真记录。`
      : "查看 AI API 中转站的公开模型每百万 Token 单价、近 30 天在线稳定性、渠道标签与独立 Key 验真档案；数据来自公开只读接口与实测样本，不构成充值保证。",
    canonicalPath: seoIsRawSitePath
      ? `/site/${encodeURIComponent(rawParam.trim().toLowerCase())}`
      : `/s/${encodeURIComponent(seoCanonicalSlug)}`,
    noindex: seoIsRawSitePath,
  });

  useEffect(() => {
    setActiveSection("sec-dossier");
    setSelectedGroupName(urlGroupParam || null);
    setGroupsExpanded(false);
    setPerfModelsExpanded(false);
    setVerifsExpanded(false);
    setQuoteChannels([]);
    setQPage(1);
    setExpandedQuoteKey(null);
    setRevealErr("");
    setLiveCheck(null);
    setLiveCheckErr("");
    setQuickKeyOpen(false);
    setQuickKeyInput("");
    setQuickKeyVisible(false);
    setQuickKeyGroup(urlGroupParam || "");
    setQuickKeyMsg(null);
    setQuickKeyBusy(false);
    setNoticeExpanded(false);
    setContactCopyState(null);
    setShareModalOpen(false);
    setRevealed(
      (stationToken ? getCachedReveal(stationToken) : null) ||
        (rawParam ? getCachedReveal(rawParam) : null),
    );
  }, [rawParam, stationToken, urlGroupParam]);

  useEffect(() => {
    setQuickKeyGroup(selectedGroupName || "");
  }, [selectedGroupName]);

  // Close the "更多操作" menu on outside click or Escape
  useEffect(() => {
    const onDocPointer = (e: MouseEvent) => {
      const el = moreMenuRef.current;
      if (el?.open && !el.contains(e.target as Node)) {
        el.open = false;
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && moreMenuRef.current?.open) {
        moreMenuRef.current.open = false;
      }
    };
    document.addEventListener("mousedown", onDocPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  // Gentle scroll-spy to keep sticky anchor bar highlighted as the user scrolls
  useEffect(() => {
    if (!detailQ.data?.ok || typeof IntersectionObserver === "undefined") return;
    const ids: SectionId[] = ["sec-dossier", "sec-quotes", "sec-evidence", "sec-history"];
    const elements = ids
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => el !== null);
    if (elements.length === 0) return;

    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((en) => en.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        const topId = visible[0]?.target.id as SectionId | undefined;
        if (topId) setActiveSection(topId);
      },
      { rootMargin: "-120px 0px -58% 0px", threshold: 0 },
    );
    elements.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [detailQ.data?.ok, rawParam]);

  const toggleQuoteChannel = (tag: ChannelTagId) => {
    setQuoteChannels((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
    setQPage(1);
  };

  const quotesQ = useQuery({
    queryKey: ["site-quotes", rawParam, selectedGroupName || "", qSearch.trim(), qLane, quoteChannels.join(","), qPage],
    queryFn: () =>
      fetchSiteQuotes(rawParam, {
        q: qSearch.trim(),
        group: selectedGroupName || undefined,
        lane: qLane,
        channel: quoteChannels.length > 0 ? quoteChannels : undefined,
        page: qPage,
      }),
    enabled: !!rawParam,
  });

  const historyQ = useQuery({
    queryKey: ["site-history", rawParam, Boolean(authToken)],
    queryFn: () => fetchSiteHistory(rawParam),
    enabled: !!rawParam,
  });

  const reviewsQ = useQuery({
    queryKey: ["site-reviews", rawParam],
    queryFn: () => fetchSiteReviews(rawParam),
    enabled: !!rawParam,
  });

  const reviewMut = useMutation({
    mutationFn: () =>
      postSiteReview(rawParam, {
        rating,
        authorLabel: authorLabel.trim() || "匿名用户",
        tags: [],
        comment: comment.trim(),
      }),
    onSuccess: () => {
      setComment("");
      qc.invalidateQueries({ queryKey: ["site-reviews", rawParam] });
      qc.invalidateQueries({ queryKey: ["site-detail", rawParam] });
    },
    onError: (err) => {
      if (err instanceof ApiError && (err.status === 401 || err.code === "auth_required")) {
        appStore.openAuthGate("免费登录后即可发布你的真实使用评价", "register");
      }
    },
  });

  const scrollToSection = (id: SectionId) => {
    setActiveSection(id);
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const closeMoreMenu = () => {
    if (moreMenuRef.current) moreMenuRef.current.open = false;
  };

  if (detailQ.isLoading) {
    return <div className="py-16 text-center text-sm text-slate-400">正在加载站点实时档案…</div>;
  }
  if (detailQ.isError || !detailQ.data?.ok) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900">
        <p className="text-base font-bold">未找到站点：{rawParam}</p>
        <Link href="/" className="mt-3 inline-block text-sm font-semibold text-blue-600 hover:underline">
          ← 返回比价大厅
        </Link>
      </div>
    );
  }

  const {
    station,
    steadyAlternatives = [],
    flagshipQuotes,
    latestVerification,
    verifications,
    recentHealthDays,
    reviewSummary,
    passport,
    dossierExtra = null,
  } = detailQ.data;
  const verificationLayers =
    (detailQ.data as { verificationLayers?: PublicVerificationLayers | null }).verificationLayers ?? null;
  const loginGroupsCount = station.dossier?.postLoginGroupsCount ?? 0;
  const verifiedModels = station.dossier?.keyVerifiedModels;
  const verifiedCount = verifiedModels?.count ?? 0;
  const coverageLow = verifiedCount > 0 && station.modelCount > 0 && verifiedCount < station.modelCount * 0.5;
  const verifiedProtocolNames: Record<string, string> = {
    anthropic: "Claude 原生",
    "openai-response": "Codex Responses",
    gemini: "Gemini 原生",
    "image-generation": "图像生成",
  };
  const protocolList = verifiedModels?.protocols.map((p) => verifiedProtocolNames[p] ?? p).join(" / ");
  const coverageTitle = [
    "默认 Key 的模型目录，非逐款调用测试",
    protocolList && `实测协议：${protocolList}`,
    verifiedModels?.probedAt && `实测时间：${verifiedModels.probedAt}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const siteId = station.siteToken || rawParam;
  const isStationMasked = Boolean(station.isDomainMasked || isMaskedDomain(station.domain));
  const showMaskUnlock = isStationMasked && !revealed;
  const effectiveDomain = revealed?.domain || station.domain;

  const selfProfile = resolveSelfOpProfile(effectiveDomain) || resolveSelfOpProfile(station.domain);
  const isSelfOperated = Boolean(station.isSelfOperated || selfProfile || isSelfOperatedDomain(effectiveDomain));
  const stationPartnerTier = resolvePartnerTier({
    domain: effectiveDomain,
    partnerTier: station.partnerTier,
    isSelfOperated,
    isAffiliatePartner: !isSelfOperated && Boolean(station.isAffiliatePartner),
  });
  const supportsInvoice = station.supportsInvoice ?? Boolean(selfProfile?.supportsInvoice);
  const supportsContract = station.supportsContract ?? Boolean(selfProfile?.supportsContract);
  const supportsSla = station.supportsSla ?? Boolean(selfProfile?.supportsSlaDoc);

  const hiddenCosts = computeHiddenCosts({
    uptime30d: station.uptime30d,
    verifTtftMs: station.verifTtftMs ?? latestVerification?.ttftMs ?? null,
    medianMs: station.medianMs,
    verifLevel: station.verifLevel,
    hasCaveatGroups: station.hasCaveatGroups,
    topupPrice: station.topupPrice,
    priceZone: station.priceZone ?? null,
    supportsInvoice,
    supportsContract,
    supportsSla,
  });

  const showSteadyAlternatives =
    station.priceZone === "extreme-low-risk" ||
    (station.uptime30d != null && station.uptime30d < 95) ||
    station.isFlagged;
  const steadyReasonParts = [
    station.priceZone === "extreme-low-risk" ? "报价处于极低价风险带（低于中位价 30%）" : "",
    station.uptime30d != null && station.uptime30d < 95
      ? `近 30 天在线率偏低（${Number(station.uptime30d.toFixed(1))}%）`
      : "",
    station.isFlagged ? "存在平台风险预警记录" : "",
  ].filter(Boolean);

  const mappedDom = siteTokenMap[siteId];
  const isCmp =
    compare.includes(siteId) ||
    compare.includes(station.domain) ||
    Boolean(mappedDom && compare.includes(mappedDom));
  const handleToggleCompare = () => {
    if (!compare.includes(siteId) && compare.includes(station.domain)) {
      appStore.toggleCompare(station.domain);
    } else {
      appStore.toggleCompare(siteId);
    }
  };

  const isWarn = station.verifLevel === "L2!" || station.isFlagged;

  const rawBaseUrl = revealed?.baseUrl
    ? revealed.baseUrl
    : station.serverAddress && !isMaskedDomain(station.serverAddress)
      ? station.serverAddress
      : `https://${effectiveDomain}`;
  const baseUrl = rawBaseUrl.trim().replace(/\/+$/, "");
  const baseUrlV1 = baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
  const resolvedTesterBaseUrl = !showMaskUnlock && !isMaskedDomain(baseUrl) ? baseUrl : undefined;

  const formatRevealError = (err: unknown): string => {
    if (err instanceof ApiError && (err.status === 401 || err.code === "auth_required")) {
      return "查看完整真实地址需先免费登录账号";
    }
    if (err instanceof ApiError && (err.status === 429 || err.code === "reveal_rate_limited")) {
      return "操作过于频繁，请稍等 1 分钟后再试（登录后可享更高解锁额度）";
    }
    return err instanceof Error && err.message ? err.message : "暂时无法解锁站点完整地址，请稍后重试";
  };

  const writeClipboard = async (txt: string) => {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(txt);
        return;
      } catch {
        // fallback below
      }
    }
    const ta = document.createElement("textarea");
    ta.value = txt;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  };

  const handleUnlockDomain = async () => {
    if (revealing) return;
    if (!authToken) {
      appStore.openAuthGate("免费登录后即可解锁并查看站点完整地址", "register");
      return;
    }
    setRevealing(true);
    setRevealErr("");
    try {
      const res = await revealSite(siteId, "visit");
      setRevealed(res);
      appStore.rememberSiteToken(siteId, res.domain);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.code === "auth_required")) {
        appStore.openAuthGate("免费登录后即可解锁并查看站点完整地址", "register");
        return;
      }
      setRevealErr(formatRevealError(err));
    } finally {
      setRevealing(false);
    }
  };

  const handleOutboundVisit = async (intent: "visit" | "register") => {
    setRevealErr("");
    if (!authToken) {
      if (isSelfOperated && selfProfile) {
        const selfUrl = buildSelfOpUrl(`https://${selfProfile.canonicalDomain}/`, "site_detail_fulfillment", {
          content: selfProfile.canonicalDomain,
        });
        window.open(selfUrl, "_blank", "noopener,noreferrer");
        return;
      }
      appStore.openAuthGate("免费登录后即可解锁站点真实地址并访问官网", "register");
      return;
    }
    const popup = window.open("", "_blank");
    if (popup) {
      popup.opener = null;
    }
    setRevealing(true);
    try {
      const res = await revealSite(siteId, intent);
      setRevealed(res);
      appStore.rememberSiteToken(siteId, res.domain);
      const rawTargetUrl =
        intent === "register"
          ? res.goRegisterUrl || res.goUrl || res.registerUrl || `https://${res.domain}`
          : res.goUrl || res.baseUrl || `https://${res.domain}`;
      const targetUrl = buildSelfOpUrl(rawTargetUrl, "site_detail_fulfillment", {
        content: selfProfile?.canonicalDomain || res.domain,
      });
      if (popup && !popup.closed) {
        popup.location.replace(targetUrl);
      } else {
        window.location.assign(targetUrl);
      }
    } catch (err) {
      if (popup && !popup.closed) {
        popup.close();
      }
      if (err instanceof ApiError && (err.status === 401 || err.code === "auth_required")) {
        appStore.openAuthGate("免费登录后即可解锁站点真实地址并访问官网", "register");
        return;
      }
      setRevealErr(formatRevealError(err));
    } finally {
      setRevealing(false);
    }
  };

  const buildEndpointSnippet = (
    targetBase: string,
    mode: "base" | "v1" | "claude-cli" | "cursor-openai",
  ): string => {
    const cleanBase = targetBase.trim().replace(/\/+$/, "");
    const cleanV1 = cleanBase.endsWith("/v1") ? cleanBase : `${cleanBase}/v1`;
    if (mode === "base") return cleanBase;
    if (mode === "v1") return cleanV1;
    if (mode === "claude-cli") {
      return `export ANTHROPIC_BASE_URL="${cleanBase}"\nexport ANTHROPIC_AUTH_TOKEN="sk-替换成你在该站创建的令牌"`;
    }
    return `Base URL: ${cleanV1}\nAPI Key:  sk-替换成你在该站创建的令牌`;
  };

  const handleCopyEndpoint = async (
    id: string,
    mode: "base" | "v1" | "claude-cli" | "cursor-openai",
  ) => {
    setRevealErr("");
    let targetBase = baseUrl;
    if (showMaskUnlock || isMaskedDomain(targetBase)) {
      if (!authToken) {
        appStore.openAuthGate("免费登录后即可解锁并一键复制站点完整接口地址", "register");
        return;
      }
      setRevealing(true);
      try {
        const res = await revealSite(siteId, "copy_url");
        setRevealed(res);
        appStore.rememberSiteToken(siteId, res.domain);
        targetBase = (res.baseUrl || `https://${res.domain}`).trim().replace(/\/+$/, "");
      } catch (err) {
        setRevealing(false);
        if (err instanceof ApiError && (err.status === 401 || err.code === "auth_required")) {
          appStore.openAuthGate("免费登录后即可解锁并一键复制站点完整接口地址", "register");
          return;
        }
        setRevealErr(formatRevealError(err));
        return;
      }
      setRevealing(false);
    }
    await writeClipboard(buildEndpointSnippet(targetBase, mode));
    setCopiedIdx(id);
    setTimeout(() => setCopiedIdx(null), 1600);
  };

  const handleLivePriceCheck = async () => {
    if (liveChecking) return;
    if (!authToken) {
      appStore.openAuthGate("免费登录后即可实时直连官网核对最新报价", "register");
      return;
    }
    setLiveChecking(true);
    setLiveCheckErr("");
    try {
      const res = await fetchSiteLivePriceCheck(siteId);
      setLiveCheck(res);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.code === "auth_required")) {
        appStore.openAuthGate("免费登录后即可实时直连官网核对最新报价", "register");
        return;
      }
      setLiveCheckErr(err instanceof Error && err.message ? err.message : "实时核对失败，请稍后重试");
    } finally {
      setLiveChecking(false);
    }
  };

  const fetchedAgeHours = (() => {
    const ts = Date.parse(station.fetchedAt || "");
    return Number.isFinite(ts) ? (Date.now() - ts) / 3_600_000 : null;
  })();
  const isStaleSnapshot = fetchedAgeHours !== null && fetchedAgeHours > 48;

  const totalChecks = recentHealthDays.reduce((s, d) => s + d.checksTotal, 0);
  const okChecks = recentHealthDays.reduce((s, d) => s + d.checksOk, 0);

  // Extract structured dossier & infrastructure facts
  const dp = (station.deepProfile || {}) as Record<string, any>;
  const eng = dp.engine || {};
  const onb = dp.onboarding || {};
  const bil = dp.billing || {};
  const cap = dp.capabilities || {};
  const inf = dp.infra || {};
  const sup = dp.support || {};
  const mods = cap.modalities || {};

  const rawOverviewPayMethods = [
    ...(station.dossier?.payMethods ?? []),
    ...(passport?.payMethods ?? []),
    ...(Array.isArray(bil.payMethods) ? bil.payMethods : []),
  ]
    .map((v) => String(v ?? "").trim())
    .filter(Boolean);
  const allPayChips = translatePayMethods(rawOverviewPayMethods);
  const unitCnyRate = station.topupPrice != null && station.topupPrice > 0 ? station.topupPrice : 1;
  const legacyDeclaredUsd = typeof onb.newUserQuota === "number" ? onb.newUserQuota / 500_000 : undefined;
  const { observed, declared, primary: gift } = signupBonusFacts(station.dossier?.signupBonus, legacyDeclaredUsd);
  const observedBonusUsd =
    station.dossier?.signupBonus?.observedUsd != null &&
    Number.isFinite(station.dossier.signupBonus.observedUsd) &&
    station.dossier.signupBonus.observedUsd > 0
      ? station.dossier.signupBonus.observedUsd
      : null;
  const declaredBonusUsd = (() => {
    const val = station.dossier?.signupBonus?.declaredUsd ?? legacyDeclaredUsd;
    return val != null && Number.isFinite(val) && val > 0 ? val : null;
  })();
  const showSeparateDeclaredBonus =
    declaredBonusUsd != null &&
    (observedBonusUsd == null || Math.abs(declaredBonusUsd - observedBonusUsd) > 1e-6);
  const hasCheckin = Boolean(hasDailyCheckin(station.dossier) || onb.checkinEnabled === true);
  const minTopupText = formatCnyQuotaAmount(bil.minTopup, unitCnyRate);
  const minTopupCny = parseMinTopupCny(bil.minTopup, unitCnyRate);
  const dossierMinTopupCny =
    station.dossier?.minTopupCny != null &&
    Number.isFinite(station.dossier.minTopupCny) &&
    station.dossier.minTopupCny > 0
      ? station.dossier.minTopupCny
      : null;
  const effectiveMinTopupCny = dossierMinTopupCny ?? minTopupCny ?? null;
  const rawMinTopupStr = typeof bil.minTopup === "string" ? bil.minTopup.trim() : "";
  const minTopupExtraNote =
    rawMinTopupStr && !/^[¥￥$]?\s*\d+(\.\d+)?\s*元?$/.test(rawMinTopupStr)
      ? rawMinTopupStr
      : null;
  const allLoginMethods = translateLoginMethods([
    ...(dossierExtra?.loginMethods ?? []),
    ...(station.dossier?.oauthProviders ?? []),
    ...(Array.isArray(onb.oauth) ? onb.oauth.map((x: unknown) => String(x || "")) : []),
  ]);
  const effectiveRegistrationEnabled: boolean | null =
    station.dossier?.registrationEnabled ??
    passport?.registrationEnabled ??
    (typeof onb.registerEnabled === "boolean" ? onb.registerEnabled : null);
  const effectiveEmailVerify: boolean | null =
    station.dossier?.emailVerify ??
    passport?.emailVerify ??
    (typeof onb.emailVerif === "boolean" ? onb.emailVerif : null);
  const hasTurnstile = Boolean(
    station.dossier?.turnstile === true || passport?.turnstile === true || onb.turnstile === true,
  );
  const requiresInviteCode = Boolean(
    onb.inviteOnly === true || onb.inviteRequired === true || allLoginMethods.includes("邀请码"),
  );
  const displayLoginMethods = requiresInviteCode
    ? allLoginMethods.filter((m) => m !== "邀请码")
    : allLoginMethods;
  const rateStrictlyGuarded = isRateGuarded(passport);
  const rateConfirmed =
    !rateStrictlyGuarded &&
    (passport?.rateGrade === "L-A" ||
      passport?.rateGrade === "L-B" ||
      passport?.rateFlag === "VERIFIED" ||
      passport?.rateFlag === "MULTI_SOURCE");
  const rateUpdated = formatRateUpdatedShort(
    passport?.gates?.find((g) => g.key === "rate")?.probedAt ?? station.fetchedAt,
  );
  // Confirmed rates keep their price fold visible instead of blocking as unverified.
  const rateGuardedOrExpired = rateStrictlyGuarded;
  const rateVerifBadge: { label: string; title: string; cls: string } = rateStrictlyGuarded
    ? {
        label: `未核实${rateUpdated ? ` · ${rateUpdated.short}` : ""}`,
        title: [
          passport?.rateEvidence || station.topupNote,
          rateUpdated ? `汇率未核实 · 更新于 ${rateUpdated.full}` : "汇率未核实",
        ]
          .filter(Boolean)
          .join(" · "),
        cls: "border-amber-200/90 bg-amber-50/85 text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300",
      }
    : rateConfirmed
      ? {
          label: `已核实${rateUpdated ? ` · ${rateUpdated.short}` : ""}`,
          title: [
            passport?.rateEvidence || station.topupNote,
            rateUpdated ? `汇率已核实 · 更新于 ${rateUpdated.full}` : "汇率已核实",
          ]
            .filter(Boolean)
            .join(" · "),
          cls: "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300",
        }
      : {
          label: `未核实${rateUpdated ? ` · ${rateUpdated.short}` : ""}`,
          title: [
            passport?.rateEvidence || station.topupNote,
            rateUpdated ? `汇率未核实 · 更新于 ${rateUpdated.full}` : "汇率未核实",
          ]
            .filter(Boolean)
            .join(" · "),
          cls: "border-slate-200/85 bg-slate-50/80 text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300",
        };
  const epLowerForOverview = (station.endpoints || []).map((e) => e.toLowerCase());
  const hasAnthropicProto = Boolean(
    cap.anthropicApi ||
      epLowerForOverview.some((e) => e.includes("messages") || e.includes("anthropic")) ||
      verifiedModels?.protocols?.includes("anthropic"),
  );
  const hasResponsesProto = Boolean(
    cap.responsesApi ||
      epLowerForOverview.some((e) => e.includes("responses")) ||
      verifiedModels?.protocols?.includes("openai-response"),
  );
  const hasGeminiProto = Boolean(
    cap.geminiApi ||
      epLowerForOverview.some((e) => e.includes("gemini")) ||
      verifiedModels?.protocols?.includes("gemini"),
  );
  const overviewModalityParts = [
    mods.chat > 0 ? `对话 ${mods.chat}` : "",
    mods.image > 0 ? `生图 ${mods.image}` : station.dossier?.drawingEnabled ? "支持生图" : "",
    mods.video > 0 ? `视频 ${mods.video}` : station.dossier?.videoTaskEnabled ? "支持视频" : "",
    mods.audio > 0 ? `语音 ${mods.audio}` : "",
    mods.embedding > 0 ? `向量 ${mods.embedding}` : "",
  ].filter(Boolean);
  const showQuickKeyForm = quickKeyOpen || quickKeyInput.length > 0 || quickKeyMsg !== null;

  const orderedFlagshipQuotes = urlModelParam
    ? [...flagshipQuotes].sort((a, b) => {
        const am =
          a.modelSlug.toLowerCase() === urlModelParam.toLowerCase() ||
          a.canonical.toLowerCase() === urlModelParam.toLowerCase()
            ? 0
            : 1;
        const bm =
          b.modelSlug.toLowerCase() === urlModelParam.toLowerCase() ||
          b.canonical.toLowerCase() === urlModelParam.toLowerCase()
            ? 0
            : 1;
        return am - bm;
      })
    : flagshipQuotes;
  const primaryFlagship = orderedFlagshipQuotes[0] ?? null;
  const matchedUrlQuoteRow = urlModelParam
    ? quotesQ.data?.rows.find(
        (r) =>
          r.model_slug.toLowerCase() === urlModelParam.toLowerCase() ||
          r.canonical.toLowerCase() === urlModelParam.toLowerCase(),
      ) ?? null
    : null;
  const matchedUrlFlagship = urlModelParam
    ? flagshipQuotes.find(
        (q) =>
          q.modelSlug.toLowerCase() === urlModelParam.toLowerCase() ||
          q.canonical.toLowerCase() === urlModelParam.toLowerCase(),
      ) ?? null
    : null;
  const focusedFlagship = urlModelParam ? matchedUrlFlagship : primaryFlagship;
  const focusedSlug = matchedUrlQuoteRow?.model_slug || focusedFlagship?.modelSlug || urlModelParam;
  const focusedCanonical = matchedUrlQuoteRow?.canonical || focusedFlagship?.canonical;
  const hasModelFocus = [focusedSlug, focusedCanonical].some(
    (value) => value?.trim() && value.trim().toLowerCase() !== "unknown",
  );
  const primaryModelSlug = focusedSlug || "deepseek-v4.1-flash";
  const primaryRawModel = urlModelParam
    ? matchedUrlQuoteRow?.raw_model_name ||
      matchedUrlQuoteRow?.rawModelName ||
      matchedUrlQuoteRow?.canonical ||
      (matchedUrlFlagship &&
      "rawModelName" in matchedUrlFlagship &&
      typeof (matchedUrlFlagship as Record<string, unknown>).rawModelName === "string"
        ? String((matchedUrlFlagship as Record<string, unknown>).rawModelName)
        : matchedUrlFlagship?.canonical ?? urlModelParam)
    : primaryFlagship &&
        "rawModelName" in primaryFlagship &&
        typeof (primaryFlagship as Record<string, unknown>).rawModelName === "string"
      ? String((primaryFlagship as Record<string, unknown>).rawModelName)
      : primaryFlagship?.canonical ?? null;

  const openFocusedKeyTester = () =>
    appStore.openKeyTester(siteId, station.name, resolvedTesterBaseUrl, {
      model: primaryModelSlug,
      rawModel: primaryRawModel || undefined,
      group: selectedGroupName || undefined,
      protocol: primaryModelSlug.toLowerCase().includes("claude") && cap.anthropicApi ? "anthropic" : "openai",
    });

  const safeTokenPath = normalizeTokenPath(dossierExtra?.tokenPath);
  const hasUnlockedDomain =
    !showMaskUnlock &&
    Boolean(effectiveDomain) &&
    !isMaskedDomain(effectiveDomain) &&
    !effectiveDomain.startsWith("rp_");
  const deepTokenUrl = (() => {
    if (!hasUnlockedDomain) return null;
    try {
      const origin = new URL(baseUrl).origin;
      const host = new URL(origin).hostname.trim().toLowerCase();
      if (!host || isMaskedDomain(host) || host.startsWith("rp_")) return null;
      return `${origin}${safeTokenPath}`;
    } catch {
      const dom = effectiveDomain.trim().toLowerCase();
      if (!dom || isMaskedDomain(dom) || dom.startsWith("rp_")) return null;
      return `https://${dom}${safeTokenPath}`;
    }
  })();

  const handleOpenWindowForKey = () => {
    const activeGroup = quickKeyGroup.trim() || selectedGroupName || focusedFlagship?.groupName || undefined;
    const matchedGroup = activeGroup
      ? station.groups.find((g) => g.name.trim().toLowerCase() === activeGroup.toLowerCase())
      : undefined;
    const inferredProto: "openai" | "anthropic" =
      primaryModelSlug.toLowerCase().includes("claude") && cap.anthropicApi ? "anthropic" : "openai";
    const quoteContext: WorkspaceQuoteContext = {
      modelSlug: primaryModelSlug,
      displayName: focusedFlagship?.displayName || primaryModelSlug,
      rawModel: primaryRawModel || undefined,
      groupName: activeGroup,
      groupRatio: matchedGroup?.ratio ?? null,
      protocol: inferredProto,
      inputCny: focusedFlagship?.inputCny ?? null,
      outputCny: focusedFlagship?.outputCny ?? null,
      cacheCny: focusedFlagship?.cacheCny ?? null,
      monthlyCny: focusedFlagship?.monthlyCny ?? null,
      savingsPct: focusedFlagship?.savingsPct ?? null,
      topupPrice: station.topupPrice ?? null,
      minTopupCny: effectiveMinTopupCny,
      rateEvidence: passport?.rateEvidence ?? null,
      probedTtftMs: station.verifTtftMs ?? latestVerification?.ttftMs ?? null,
      probedTps: station.verifTps ?? latestVerification?.tps ?? null,
    };
    appStore.openMiniBrowser(siteId, station.name, station.siteToken, false, quoteContext);
  };

  const handleQuickKeyIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (quickKeyBusy) return;
    const trimmedKey = quickKeyInput.trim();
    if (!trimmedKey) {
      setQuickKeyMsg({ tone: "error", text: "请先贴入你在该站创建的 API Key（例如 sk-...）" });
      return;
    }
    if (trimmedKey.length < 6) {
      setQuickKeyMsg({ tone: "error", text: "API Key 长度至少 6 位，请检查是否完整粘贴" });
      return;
    }

    let targetDomain = hasUnlockedDomain ? effectiveDomain.trim().toLowerCase() : "";
    let targetBaseUrl = hasUnlockedDomain ? baseUrl : "";

    if (!targetDomain) {
      if (!authToken) {
        setQuickKeyMsg({
          tone: "error",
          text: "请先免费登录解锁该站真实地址，解锁后再点击「验真并配端」",
        });
        appStore.openAuthGate(
          "免费登录后即可解锁站点真实地址，并将 Key 加密存入密码本后发起 3 秒验真与配端",
          "register",
        );
        return;
      }
      setQuickKeyBusy(true);
      setQuickKeyMsg(null);
      try {
        const res = await revealSite(siteId, "token");
        setRevealed(res);
        appStore.rememberSiteToken(siteId, res.domain);
        targetDomain = res.domain.trim().toLowerCase();
        targetBaseUrl = (res.baseUrl || `https://${targetDomain}`).trim().replace(/\/+$/, "");
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.code === "auth_required")) {
          setQuickKeyMsg({
            tone: "error",
            text: "请先免费登录解锁该站真实地址，解锁后再点击「验真并配端」",
          });
          appStore.openAuthGate(
            "免费登录后即可解锁站点真实地址，并将 Key 加密存入密码本后发起 3 秒验真与配端",
            "register",
          );
          return;
        }
        setQuickKeyMsg({ tone: "error", text: formatRevealError(err) });
        return;
      } finally {
        setQuickKeyBusy(false);
      }
    }

    if (
      !targetDomain ||
      !targetDomain.includes(".") ||
      isMaskedDomain(targetDomain) ||
      targetDomain.startsWith("rp_")
    ) {
      setQuickKeyMsg({ tone: "error", text: "未能解析站点真实域名，请先解锁站点地址后重试" });
      return;
    }

    const cleanGroup = quickKeyGroup.trim();
    const targetModelId = primaryRawModel || primaryModelSlug;
    const inferredProto: "openai" | "anthropic" =
      primaryModelSlug.toLowerCase().includes("claude") && cap.anthropicApi ? "anthropic" : "openai";

    const keyId = appStore.addKeyToSite(targetDomain, station.name, {
      label: cleanGroup ? `${cleanGroup} Key` : "站内纳管 Key",
      apiKey: trimmedKey,
      groupName: cleanGroup,
      model: targetModelId,
      protocol: inferredProto,
      lastTest: null,
    });

    const savedEntry = appStore.getSnapshot().vault.find((v) => v.domain === targetDomain);
    const savedKeys = savedEntry?.keys ?? [];
    const hitIdx = savedKeys.findIndex((k) => k.id === keyId || k.apiKey.trim() === trimmedKey);
    if (!savedEntry || hitIdx < 0) {
      setQuickKeyMsg({ tone: "error", text: "未能保存到密码本，请刷新后重试" });
      return;
    }
    const hitKey = savedKeys[hitIdx]!;
    const needsMetaUpdate =
      (hitKey.groupName || "") !== cleanGroup ||
      hitKey.model !== targetModelId ||
      hitKey.protocol !== inferredProto;
    if (hitIdx > 0 || needsMetaUpdate) {
      const reordered = [
        { ...hitKey, groupName: cleanGroup, model: targetModelId, protocol: inferredProto },
        ...savedKeys.filter((_, idx) => idx !== hitIdx),
      ];
      appStore.upsertVault({
        ...savedEntry,
        baseUrl: targetBaseUrl || savedEntry.baseUrl,
        apiKey: trimmedKey,
        model: targetModelId,
        protocol: inferredProto,
        keys: reordered,
      });
    }

    setQuickKeyInput("");
    setQuickKeyVisible(false);
    const vaultCloudLocked = Boolean(
      authToken && (!authUnlocked || (vaultOwner && authUser && vaultOwner !== authUser.username)),
    );
    setQuickKeyMsg({
      tone: "info",
      text: vaultCloudLocked
        ? "已填入验真抽屉（云端密码本当前未解锁，解锁后才会加密同步到云端）"
        : !authToken
          ? vaultOwner
            ? "已填入本次会话，登录后自动打开 3 秒验真与一键配端"
            : "已存入本机密码本，登录后自动打开 3 秒验真与一键配端"
          : "已加密存入密码本，正在打开 3 秒验真与配端抽屉",
    });

    appStore.openKeyTester(targetDomain, station.name, targetBaseUrl || `https://${targetDomain}`, {
      model: primaryModelSlug,
      rawModel: primaryRawModel || undefined,
      group: cleanGroup || undefined,
      protocol: inferredProto,
    });
  };

  const handleCopyContact = async (copyKey: string, value: string) => {
    const ok = await copyTextStrict(value);
    setContactCopyState({ key: copyKey, ok });
    window.setTimeout(() => {
      setContactCopyState((prev) => (prev?.key === copyKey ? null : prev));
    }, ok ? 1800 : 2800);
  };

  // Single deduplicated announcement source (fullNotice is server-omitted before unlock)
  const intelNotice =
    (dossierExtra?.fullNotice || "").trim() ||
    (station.dossier?.noticeExcerpt || "").trim() ||
    (typeof sup.noticeExcerpt === "string" ? sup.noticeExcerpt.trim() : "");
  const intelNoticeLocked = Boolean(!intelNotice && dossierExtra?.hasFullNotice && !hasUnlockedDomain);
  const noticeMentionsBonus = Boolean(
    intelNotice && /赠|送\s*\$|体验金|首充|福利/.test(intelNotice),
  );

  // Privacy-gated contacts & links (appear ONCE in Band A Col 3)
  const intelLinks: Array<{ key: string; label: string; href: string }> = [];
  const intelCopyContacts: Array<{ key: string; label: string; value: string }> = [];
  if (hasUnlockedDomain) {
    const docsHref = safeExternalUrl(dossierExtra?.docsUrl) || safeExternalUrl(station.docsUrl);
    if (docsHref) intelLinks.push({ key: "docs", label: "站方文档", href: docsHref });
    const shopHref = safeExternalUrl(dossierExtra?.shopUrl);
    if (shopHref) intelLinks.push({ key: "shop", label: "充值 / 发卡入口", href: shopHref });
    const supportHref = safeExternalUrl(dossierExtra?.supportUrl);
    if (supportHref) intelLinks.push({ key: "support", label: "客服 / 工单", href: supportHref });
    const discordRaw = (dossierExtra?.discord || "").trim();
    const discordHref = safeExternalUrl(discordRaw);
    if (discordHref) {
      intelLinks.push({ key: "discord", label: "Discord", href: discordHref });
    } else if (discordRaw && !isMaskedDomain(discordRaw)) {
      intelCopyContacts.push({ key: "discord:0", label: "Discord", value: discordRaw });
    }
    (dossierExtra?.qqGroups ?? []).forEach((item, idx) => {
      const val = item.trim();
      if (val && !isMaskedDomain(val)) {
        intelCopyContacts.push({ key: `qq:${idx}`, label: "QQ 群", value: val });
      }
    });
    const seenTg = new Set<string>();
    (dossierExtra?.telegram ?? []).forEach((item, idx) => {
      const val = item.trim();
      if (val && !isMaskedDomain(val)) {
        seenTg.add(val.replace(/^@/, "").toLowerCase());
        intelCopyContacts.push({ key: `tg:${idx}`, label: "Telegram", value: val });
      }
    });
    const tgBot = typeof sup.telegramBot === "string" ? sup.telegramBot.trim().replace(/^@/, "") : "";
    if (tgBot && !isMaskedDomain(tgBot) && !seenTg.has(tgBot.toLowerCase())) {
      intelCopyContacts.push({ key: "tg:bot", label: "Telegram", value: `@${tgBot}` });
    }
    (dossierExtra?.wechat ?? []).forEach((item, idx) => {
      const val = item.trim();
      if (val && !isMaskedDomain(val)) {
        intelCopyContacts.push({ key: `wx:${idx}`, label: "微信", value: val });
      }
    });
  }
  const intelCounts = {
    docs: dossierExtra?.contactCounts?.docs ?? (dossierExtra?.docsUrl?.trim() || station.docsUrl?.trim() ? 1 : 0),
    shop: dossierExtra?.contactCounts?.shop ?? (dossierExtra?.shopUrl?.trim() ? 1 : 0),
    support: dossierExtra?.contactCounts?.support ?? (dossierExtra?.supportUrl?.trim() ? 1 : 0),
    community:
      dossierExtra?.contactCounts?.community ??
      (dossierExtra?.qqGroups?.filter((s) => s.trim()).length ?? 0) +
        (dossierExtra?.telegram?.filter((s) => s.trim()).length ?? 0) +
        (dossierExtra?.wechat?.filter((s) => s.trim()).length ?? 0) +
        (dossierExtra?.discord?.trim() ? 1 : 0) +
        (typeof sup.telegramBot === "string" && sup.telegramBot.trim() ? 1 : 0),
  };
  const maskedContactParts = [
    intelCounts.docs > 0 ? "站方文档" : "",
    intelCounts.shop > 0 ? "充值/发卡入口" : "",
    intelCounts.support > 0 ? "客服/工单" : "",
    intelCounts.community > 0
      ? intelCounts.community > 1
        ? `${intelCounts.community} 个客服/社区群`
        : "客服/社区群"
      : "",
  ].filter(Boolean);
  const maskedContactSummary = maskedContactParts.join("、");

  // Four-dimensional pitfall radar & verified capabilities
  const capFp = dossierExtra?.capability ?? null;
  const billingRatioTxt =
    capFp?.billingRatio != null && Number.isFinite(capFp.billingRatio) && capFp.billingRatio > 0
      ? Number(capFp.billingRatio.toFixed(1)).toString()
      : "";
  const radarCapBadges: Array<{ key: string; label: string; cls: string; title?: string; isFail?: boolean }> = [];
  if (capFp) {
    const emeraldBadgeCls =
      "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300";
    const roseBadgeCls =
      "border-rose-200/85 bg-rose-50/85 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/55 dark:text-rose-300";
    const amberBadgeCls =
      "border-amber-200/85 bg-amber-50/85 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300";
    const blueBadgeCls =
      "border-blue-200/85 bg-blue-50/80 text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/50 dark:text-blue-300";

    if (capFp.errorStillCharged === true) {
      radarCapBadges.push({
        key: "error-charge",
        label: "失败也扣钱",
        cls: roseBadgeCls,
        title: "实测请求失败时账户余额仍被扣减",
        isFail: true,
      });
    }
    if (capFp.billingConsistent === false) {
      radarCapBadges.push({
        key: "billing",
        label: billingRatioTxt ? `多扣 ${billingRatioTxt} 倍` : "多扣钱",
        cls: roseBadgeCls,
        title: billingRatioTxt ? `实测扣费约为公开标价的 ${billingRatioTxt} 倍` : "实测扣费高于公开标价",
        isFail: true,
      });
    }
    if (capFp.modelMatch === false) {
      radarCapBadges.push({
        key: "model",
        label: "疑似换模型",
        cls: roseBadgeCls,
        title: "实测返回模型与请求模型不一致",
        isFail: true,
      });
    }
    if (capFp.toolCallOk === false) {
      radarCapBadges.push({
        key: "tool",
        label: "调工具失败",
        cls: roseBadgeCls,
        title: "实测工具调用未正常返回",
        isFail: true,
      });
    }
    if (capFp.rateLimited429 === true) {
      radarCapBadges.push({
        key: "concurrency",
        label: "并发易限流",
        cls: roseBadgeCls,
        title: "实测同时发起多路请求时触发限流",
        isFail: true,
      });
    }
    if (capFp.context16kOk === false) {
      radarCapBadges.push({
        key: "context16k",
        label: "长文会截断",
        cls: roseBadgeCls,
        title: "实测长对话内容发生截断或异常",
        isFail: true,
      });
    }

    if (capFp.billingConsistent === true) {
      radarCapBadges.push({
        key: "billing",
        label: "扣费准确",
        cls: emeraldBadgeCls,
        title: "实测扣费与公开标价一致",
      });
    }
    if (capFp.modelMatch === true) {
      radarCapBadges.push({
        key: "model",
        label: "模型对版",
        cls: emeraldBadgeCls,
        title: "实测返回模型与标称一致",
      });
    }
    if (capFp.toolCallOk === true) {
      radarCapBadges.push({
        key: "tool",
        label: "工具可用",
        cls: emeraldBadgeCls,
        title: "实测工具调用正常",
      });
    }
    if (capFp.promptCacheHit === true) {
      radarCapBadges.push({
        key: "cache",
        label: "支持缓存省钱",
        cls: emeraldBadgeCls,
        title: "实测重复对话可命中缓存省钱",
      });
    }
    if (capFp.concurrencyOk === true && capFp.rateLimited429 !== true) {
      radarCapBadges.push({
        key: "concurrency",
        label: "并发稳定",
        cls: emeraldBadgeCls,
        title: "实测多路并发稳定通过",
      });
    }
    if (capFp.context16kOk === true) {
      radarCapBadges.push({
        key: "context16k",
        label: "长文可用",
        cls: emeraldBadgeCls,
        title: "实测长对话内容完整通过",
      });
    }
    if (capFp.thinkingOk === true) {
      radarCapBadges.push({
        key: "thinking",
        label: "支持深度思考",
        cls: blueBadgeCls,
        title: "实测支持深度思考输出",
      });
    }
    const imgPx = (capFp.imageActualPx || "").trim();
    if (imgPx) {
      const imgPxDisp = imgPx.replace(/\s*x\s*/gi, "×");
      const imgSec =
        capFp.imageLatencyMs != null && Number.isFinite(capFp.imageLatencyMs) && capFp.imageLatencyMs > 0
          ? (capFp.imageLatencyMs / 1000).toFixed(1)
          : "";
      const imgModelTxt = (capFp.imageModel || "").trim();
      radarCapBadges.push({
        key: "image",
        label: `出图 ${imgPxDisp}${imgSec ? ` · ${imgSec}秒` : ""}`,
        cls: blueBadgeCls,
        title: imgModelTxt ? `实测生图模型：${imgModelTxt}` : "实测生图实际输出尺寸",
      });
    }
    if (capFp.promptCacheHit === false) {
      radarCapBadges.push({
        key: "cache",
        label: "无缓存",
        cls: amberBadgeCls,
        title: "实测重复对话未触发缓存省钱",
      });
    }
  }
  const capModelName = (capFp?.model || "").trim();
  const capDateLabel = fmtShortMonthDay(capFp?.probedAt);
  const capProbeMeta = capModelName
    ? `实测 ${capModelName}${capDateLabel ? ` · ${capDateLabel}` : ""}`
    : capDateLabel
      ? `实测 · ${capDateLabel}`
      : "";

  const tod = dossierExtra?.timeOfDay ?? null;
  const todWithMs = tod as
    | (NonNullable<typeof tod> & { dayMedianMs?: number | null; offpeakMedianMs?: number | null })
    | null;
  const peakValid = Boolean(
    tod && (tod.peakSamples ?? 0) >= 3 && tod.peakRate != null && Number.isFinite(tod.peakRate),
  );
  const dayValid = Boolean(
    tod && (tod.daySamples ?? 0) >= 3 && tod.dayRate != null && Number.isFinite(tod.dayRate),
  );
  const offpeakValid = Boolean(
    tod && (tod.offpeakSamples ?? 0) >= 3 && tod.offpeakRate != null && Number.isFinite(tod.offpeakRate),
  );
  const peakDropVsOffpeak = peakValid && offpeakValid ? tod!.offpeakRate! - tod!.peakRate! : null;
  const peakSamplesCount = tod?.peakSamples ?? 0;
  const peakStatusBadge = peakValid
    ? peakDropVsOffpeak != null && peakDropVsOffpeak >= 10
      ? {
          label: `晚间较凌晨降 ${Math.round(peakDropVsOffpeak)}%（${peakSamplesCount} 次实测）`,
          cls: "border-amber-200/90 bg-amber-50/85 text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300",
        }
      : tod!.peakRate! >= 98
        ? {
            label:
              dayValid && Math.abs(tod!.peakRate! - tod!.dayRate!) <= 2
                ? `晚间与白天持平（${peakSamplesCount} 次实测）`
                : offpeakValid && Math.abs(tod!.peakRate! - tod!.offpeakRate!) <= 2
                  ? `晚间与凌晨持平（${peakSamplesCount} 次实测）`
                  : `晚 20–24 点可达 ${fmtRateCompact(tod!.peakRate!)}%（${peakSamplesCount} 次实测）`,
            cls: "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300",
          }
        : null
    : null;
  const todSlots: Array<{
    key: string;
    label: string;
    rateText: string;
    msText: string | null;
    samplesText: string | null;
    rateTone: string;
    status: { label: string; cls: string } | null;
  }> = [];
  if (peakValid) {
    const peakRateVal = tod!.peakRate!;
    todSlots.push({
      key: "peak",
      label: "晚高峰 20–24点",
      rateText: `${fmtRateCompact(peakRateVal)}%`,
      msText:
        tod!.peakMedianMs != null && Number.isFinite(tod!.peakMedianMs) && tod!.peakMedianMs > 0
          ? `${Math.round(tod!.peakMedianMs)}ms`
          : null,
      samplesText: peakSamplesCount > 0 ? `${peakSamplesCount} 次实测` : null,
      rateTone:
        (peakDropVsOffpeak != null && peakDropVsOffpeak >= 10) || peakRateVal < 90
          ? "text-amber-700 dark:text-amber-300"
          : peakRateVal >= 98
            ? "text-emerald-700 dark:text-emerald-300"
            : "text-slate-900 dark:text-slate-100",
      status: peakStatusBadge,
    });
  }
  if (dayValid) {
    const dayRateVal = tod!.dayRate!;
    todSlots.push({
      key: "day",
      label: "白天 09–20点",
      rateText: `${fmtRateCompact(dayRateVal)}%`,
      msText:
        todWithMs?.dayMedianMs != null && Number.isFinite(todWithMs.dayMedianMs) && todWithMs.dayMedianMs > 0
          ? `${Math.round(todWithMs.dayMedianMs)}ms`
          : null,
      samplesText: tod!.daySamples && tod!.daySamples > 0 ? `${tod!.daySamples} 次实测` : null,
      rateTone:
        dayRateVal < 90 ? "text-amber-700 dark:text-amber-300" : "text-slate-900 dark:text-slate-100",
      status: null,
    });
  }
  if (offpeakValid) {
    const offpeakRateVal = tod!.offpeakRate!;
    todSlots.push({
      key: "offpeak",
      label: "凌晨 00–09点",
      rateText: `${fmtRateCompact(offpeakRateVal)}%`,
      msText:
        todWithMs?.offpeakMedianMs != null &&
        Number.isFinite(todWithMs.offpeakMedianMs) &&
        todWithMs.offpeakMedianMs > 0
          ? `${Math.round(todWithMs.offpeakMedianMs)}ms`
          : null,
      samplesText: tod!.offpeakSamples && tod!.offpeakSamples > 0 ? `${tod!.offpeakSamples} 次实测` : null,
      rateTone:
        offpeakRateVal < 90 ? "text-amber-700 dark:text-amber-300" : "text-slate-900 dark:text-slate-100",
      status: null,
    });
  }
  const history90dItems: Array<{ key: string; label: string; cls: string }> = [];
  if (tod?.priceHikes90d != null && Number.isFinite(tod.priceHikes90d) && tod.priceHikes90d > 0) {
    history90dItems.push({
      key: "hikes",
      label: `90天涨价 ${tod.priceHikes90d} 次`,
      cls: "border-amber-200/90 bg-amber-50/85 text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300",
    });
  }
  if (tod?.priceDrops90d != null && Number.isFinite(tod.priceDrops90d) && tod.priceDrops90d > 0) {
    history90dItems.push({
      key: "drops",
      label: `降价 ${tod.priceDrops90d} 次`,
      cls: "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300",
    });
  }
  if (tod?.modelsRemoved90d != null && Number.isFinite(tod.modelsRemoved90d) && tod.modelsRemoved90d > 0) {
    history90dItems.push({
      key: "removed",
      label: `下架模型 ${tod.modelsRemoved90d} 次`,
      cls: "border-slate-200/85 bg-slate-100/80 text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300",
    });
  }

  const policyFlags = dossierExtra?.policy ?? null;
  const policyRedlineSet = new Set<string>();
  const policyRedlineItems: Array<{ key: string; label: string }> = [];
  for (const raw of policyFlags?.redlines ?? []) {
    const k = raw.trim().toLowerCase();
    const label = POLICY_REDLINE_ZH[k];
    if (!label || policyRedlineSet.has(k)) continue;
    policyRedlineSet.add(k);
    policyRedlineItems.push({ key: k, label });
  }
  const policyPerkSet = new Set<string>();
  const policyPerkItems: Array<{ key: string; label: string; tone: "emerald" | "blue" }> = [];
  for (const raw of policyFlags?.perks ?? []) {
    const k = raw.trim().toLowerCase();
    const meta = POLICY_PERK_ZH[k];
    if (!meta || policyPerkSet.has(k)) continue;
    policyPerkSet.add(k);
    policyPerkItems.push({ key: k, label: meta.label, tone: meta.tone });
  }
  const extraPolicyTags: string[] = Array.isArray(sup.policyTags)
    ? (sup.policyTags as unknown[])
        .map((t) => String(t || "").trim())
        .filter((t) => Boolean(t) && !policyRedlineItems.some((r) => r.label === t) && !policyPerkItems.some((p) => p.label === t))
    : [];
  const rawPolicyExcerpt = (policyFlags?.excerpt || "").trim();
  const policyExcerpt =
    hasUnlockedDomain && rawPolicyExcerpt && !isMaskedDomain(rawPolicyExcerpt) ? rawPolicyExcerpt : "";
  const hasPolicyRow = Boolean(
    policyRedlineItems.length > 0 || policyPerkItems.length > 0 || extraPolicyTags.length > 0 || policyExcerpt,
  );
  const hasNoticeOrPolicyBand = Boolean(intelNotice || intelNoticeLocked || hasPolicyRow);

  const ownerCluster =
    dossierExtra?.ownerCluster &&
    Number.isFinite(dossierExtra.ownerCluster.size) &&
    dossierExtra.ownerCluster.size >= 2
      ? dossierExtra.ownerCluster
      : null;
  const cluster = inf.ownerCluster as
    | { id?: string; count?: number; siblings?: string[]; signals?: string[] }
    | null
    | undefined;
  const effectiveClusterSize =
    ownerCluster?.size ??
    (cluster && typeof cluster.count === "number" && cluster.count >= 2 ? cluster.count : null);
  const effectiveClusterSignals: string[] = (() => {
    const out: string[] = [];
    for (const raw of ownerCluster?.signals ?? cluster?.signals ?? []) {
      const k = String(raw || "").trim().toLowerCase();
      const label = CLUSTER_SIGNAL_ZH[k] || String(raw || "").trim();
      if (label && !out.includes(label)) out.push(label);
    }
    return out;
  })();
  const unlockedClusterSiblings: string[] = (() => {
    if (!hasUnlockedDomain || !effectiveClusterSize) return [];
    const selfDomainLow = effectiveDomain.trim().toLowerCase();
    const seenSib = new Set<string>();
    const out: string[] = [];
    for (const raw of ownerCluster?.siblings ?? cluster?.siblings ?? []) {
      const clean = String(raw || "").trim();
      const low = clean.toLowerCase();
      if (
        !clean ||
        !clean.includes(".") ||
        isMaskedDomain(clean) ||
        low.startsWith("rp_") ||
        low === selfDomainLow ||
        seenSib.has(low)
      ) {
        continue;
      }
      seenSib.add(low);
      out.push(clean);
    }
    return out;
  })();

  const scenarioNotes: Array<{ key: string; text: string; tone: "emerald" | "amber" | "rose" | "blue" }> = [];
  const probeFails = [
    capFp?.errorStillCharged === true ? "失败也扣钱" : "",
    capFp?.billingConsistent === false
      ? billingRatioTxt
        ? `多扣 ${billingRatioTxt} 倍`
        : "多扣钱"
      : "",
    capFp?.modelMatch === false ? "疑似换模型" : "",
    capFp?.toolCallOk === false ? "调工具失败" : "",
    capFp?.context16kOk === false ? "长文会截断" : "",
    capFp?.rateLimited429 === true ? "并发易限流" : "",
  ].filter(Boolean);
  const hasAnyProbeFail = probeFails.length > 0;
  if (hasAnyProbeFail) {
    scenarioNotes.push({
      key: "probe-alert",
      text: `实测提醒：${probeFails.join("、")}，大额充值前请先小额试跑`,
      tone: "rose",
    });
  } else {
    if (capFp?.toolCallOk === true) {
      scenarioNotes.push({
        key: "coding-pass",
        text: "写代码可用：工具调用实测正常",
        tone: "emerald",
      });
    }
    if (capFp?.context16kOk === true && capFp?.concurrencyOk === true) {
      scenarioNotes.push({
        key: "ctx-concurrency-pass",
        text: "长文与并发：长对话和多路并发都正常",
        tone: "emerald",
      });
    }
  }
  if (policyRedlineSet.has("ban_jailbreak")) {
    scenarioNotes.push({
      key: "tavern-ban",
      text: "酒馆提醒：站方明示禁止破甲，不适合角色扮演",
      tone: "amber",
    });
  } else if (policyRedlineSet.has("long_context_surcharge")) {
    scenarioNotes.push({
      key: "long-ctx-surcharge",
      text: "费用提醒：站方明示长上下文阶梯加价，长对话请留意折算成本",
      tone: "amber",
    });
  } else if (policyPerkSet.has("tavern_friendly")) {
    scenarioNotes.push({
      key: "tavern-ok",
      text: "酒馆适配：站方明示支持酒馆/角色扮演",
      tone: "emerald",
    });
  }
  if (scenarioNotes.length < 2 && peakDropVsOffpeak != null && peakDropVsOffpeak >= 10) {
    scenarioNotes.push({
      key: "peak-drop",
      text: `晚间提醒：晚 20–24 点较凌晨降 ${Math.round(peakDropVsOffpeak)}%，夜间高频任务建议准备备选`,
      tone: "amber",
    });
  } else if (
    scenarioNotes.length < 2 &&
    !hasAnyProbeFail &&
    peakValid &&
    tod!.peakRate! >= 98 &&
    capFp?.billingConsistent === true
  ) {
    scenarioNotes.push({
      key: "peak-solid",
      text: `主力可用：晚 20–24 点可达 ${fmtRateCompact(tod!.peakRate!)}% 且扣费准确`,
      tone: "emerald",
    });
  } else if (scenarioNotes.length === 0 && !hasAnyProbeFail && capFp?.context16kOk === true) {
    scenarioNotes.push({
      key: "ctx16k-pass",
      text: "长文可用：长对话实测通过",
      tone: "emerald",
    });
  } else if (
    scenarioNotes.length === 0 &&
    !hasAnyProbeFail &&
    capFp?.concurrencyOk === true &&
    capFp.rateLimited429 !== true
  ) {
    scenarioNotes.push({
      key: "concurrency-pass",
      text: "并发可用：多路并发实测通过",
      tone: "emerald",
    });
  } else if (scenarioNotes.length === 0 && policyPerkSet.has("invoice_ready")) {
    scenarioNotes.push({
      key: "team-invoice",
      text: "团队适配：站方支持开票/对公采购",
      tone: "blue",
    });
  }
  const topScenarioNotes = scenarioNotes.slice(0, 2);

  const buildSiteSetupHref = (modelSlug?: string, rawModel?: string | null, groupName?: string | null) => {
    const qs = new URLSearchParams();
    qs.set("mode", isSelfOperated ? "onekey" : "custom");
    if (station.name) qs.set("name", station.name);
    if (!showMaskUnlock && !isMaskedDomain(baseUrl)) {
      qs.set("baseUrl", baseUrl);
    }
    if (modelSlug) qs.set("model", modelSlug);
    if (rawModel) qs.set("rawModel", rawModel);
    if (groupName && groupName.trim().toLowerCase() !== "default") {
      qs.set("group", groupName.trim());
    }
    if (modelSlug && modelSlug.toLowerCase().includes("claude") && cap.anthropicApi) {
      qs.set("protocol", "anthropic");
    }
    return `/setup?${qs.toString()}`;
  };

  const buildSitePlaygroundHref = (modelSlug?: string, rawModel?: string | null, groupName?: string | null) => {
    const qs = new URLSearchParams();
    if (modelSlug) qs.set("model", modelSlug);
    if (rawModel) qs.set("rawModel", rawModel);
    if (station.name) qs.set("name", station.name);
    if (groupName && groupName.trim().toLowerCase() !== "default") {
      qs.set("group", groupName.trim());
    }
    if (!showMaskUnlock && !isMaskedDomain(baseUrl)) {
      qs.set("baseUrl", baseUrl);
    }
    const query = qs.toString();
    return query ? `/playground?${query}` : "/playground";
  };

  const isSavedInVault = isSiteSavedInVault(vault, siteTokenMap, effectiveDomain, station.siteToken);

  const handleCopyModelId = async (idKey: string, modelIdText: string) => {
    await writeClipboard(modelIdText);
    setCopiedIdx(idKey);
    setTimeout(() => setCopiedIdx(null), 1500);
  };

  const reputationDim = station.dims.find((d) => d.key === "reputation" || d.label.includes("口碑"));
  const reputationScore = reputationDim ? Math.round(reputationDim.score) : null;

  const availableQuoteChannels: ChannelTagId[] = Array.from(
    new Set<ChannelTagId>([
      ...(station.channelTags ?? []),
      ...(station.dossier?.channelTags ?? []),
      ...quoteChannels,
    ]),
  );

  const statusPage = inf.statusPage as
    | {
        url?: string;
        engine?: string;
        title?: string;
        status?: string;
        monitorCount?: number | null;
        upCount?: number | null;
        uptime24h?: number | null;
        avgPingMs?: number | null;
      }
    | null
    | undefined;
  const statusPageUptime24h = statusPage?.uptime24h ?? station.dossier?.statusPageMeta?.uptime24h ?? null;
  const statusPageMonitors = statusPage?.monitorCount ?? null;
  const statusPageHref = hasUnlockedDomain
    ? safeExternalUrl(statusPage?.url || sup.statusPageUrl || station.dossier?.statusPageUrl)
    : null;
  const hasAnyStatusPage = Boolean(
    statusPage?.url ||
      sup.statusPageUrl ||
      station.dossier?.statusPageUrl ||
      statusPageUptime24h != null ||
      statusPageMonitors,
  );

  const cdnLabel =
    typeof inf.cdn === "string" && inf.cdn.trim() ? inf.cdn.trim() : station.dossier?.infra?.cdn || null;
  const countryLabel =
    typeof inf.countryLabel === "string" && inf.countryLabel.trim()
      ? inf.countryLabel.trim()
      : station.dossier?.infra?.country || null;
  const asnLabel = typeof inf.asn === "string" && inf.asn.trim() ? inf.asn.trim() : null;
  const tlsDays =
    typeof inf.tlsDays === "number" && Number.isFinite(inf.tlsDays)
      ? inf.tlsDays
      : station.dossier?.infra?.tlsDays ?? null;
  const hasHttp3 = Boolean(cap.http3 || station.dossier?.infra?.h3);
  const hasCors = Boolean(cap.corsEnabled);
  const rawMirrors = Array.isArray(inf.mirrorDomains)
    ? (inf.mirrorDomains as unknown[]).map((m) => String(m || "").trim()).filter(Boolean)
    : [];
  const unlockedMirrors = hasUnlockedDomain
    ? rawMirrors.filter((m) => !isMaskedDomain(m) && !m.startsWith("rp_"))
    : [];
  const engineLabel = eng.system
    ? `${eng.system}${eng.version ? ` ${eng.version}` : ""}`
    : station.dossier?.systemLabel || null;

  const verifList = (verifications || (latestVerification ? [latestVerification] : [])) as SiteVerifItem[];
  const observations = (detailQ.data as { observations?: Evidence } | undefined)?.observations ?? null;
  const perfByModel = observations?.publicTelemetry?.perfByModel ?? [];
  const perf24hSr = observations?.publicTelemetry?.perf24hSr ?? observations?.summary?.perf24hSr ?? null;
  const perf24hReqs = observations?.publicTelemetry?.perf24hReqs ?? observations?.summary?.perf24hReqs ?? null;
  const totalUsers: number | null = (() => {
    const raw =
      (observations?.publicTelemetry as { totalUsers?: number | null } | null | undefined)?.totalUsers ??
      (typeof eng.totalUsers === "number" ? eng.totalUsers : typeof dp.totalUsers === "number" ? dp.totalUsers : null);
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.round(raw) : null;
  })();
  const weekTokInfo = fmtSiteWeekTokens(observations?.publicTelemetry?.weekTokens);
  const ageText =
    station.domainAgeDays != null && Number.isFinite(station.domainAgeDays) && station.domainAgeDays >= 0
      ? fmtAgeShort(station.domainAgeDays)
      : null;
  const rankText =
    station.trafficRank != null && Number.isFinite(station.trafficRank) && station.trafficRank > 0
      ? fmtRank(station.trafficRank)
      : null;
  const evidenceCount = perfByModel.length + verifList.length;
  const hasChannelMonitors = Boolean(
    (observations?.l1?.channels && observations.l1.channels.length > 0) ||
      (observations?.spots && observations.spots.length > 0) ||
      (observations?.procurement && observations.procurement.length > 0),
  );

  const unifiedRating = getUnifiedRating(station.score, station.verifLevel, station.grade);
  const resolvedShield = resolveAuthenticityShield({
    verifLevel: station.verifLevel,
    modelSlug: focusedSlug,
    modelCanonical: focusedCanonical,
    verifReports: verifList.map((v) => ({
      tier: v.tier,
      verdict: v.verdict,
      modelSlug: hasModelFocus ? v.modelSlug ?? null : null,
      uptime24h: v.uptime24h,
      ttftMs: v.ttftMs,
      tps: v.tps,
      cacheHitRate: v.cacheHitRate ?? null,
      iqPassed: v.iqPassed ?? null,
      iqTotal: v.iqTotal ?? null,
      sourceName: v.sourceName,
      summary: v.summary,
      sourceUrl: null,
      verifiedAt: v.verifiedAt,
    })),
  });
  const shieldState =
    !hasModelFocus && resolvedShield.isAlert
      ? {
          ...resolvedShield,
          tone: "alert_suspect" as const,
          label: "站内有预警",
          title: "部分型号或站级记录存在风险，不代表全站型号。点击查看验证证据",
        }
      : !hasModelFocus && resolvedShield.isVerified
        ? { ...resolvedShield, label: "站级记录", title: "站点内有测试记录，但未能确定其覆盖型号。点击查看验证证据" }
        : resolvedShield;

  type ModelKeyProof = {
    status: "passed" | "failed" | "http_only";
    verdict?: string | null;
    groupName?: string | null;
    iqPassed?: number | null;
    iqTotal?: number | null;
    iqScore?: number | null;
    authScore?: number | null;
    ttftMs?: number | null;
    cachePct?: number | null;
  };
  const keyProofMap = new Map<string, ModelKeyProof[]>();
  const pushKeyProof = (key: string, proof: ModelKeyProof) => {
    const list = keyProofMap.get(key) ?? [];
    list.push(proof);
    keyProofMap.set(key, list);
  };
  for (const s of observations?.spots ?? []) {
    const key = (s.model_slug || "").trim().toLowerCase();
    if (!key) continue;
    const status: ModelKeyProof["status"] =
      s.ok === 0 || s.passed === 0 ? "failed" : s.passed === 1 ? "passed" : "http_only";
    pushKeyProof(key, {
      status,
      groupName: s.group_name || "default",
      iqScore: s.iq_score,
      authScore: s.authenticity_score,
      ttftMs: s.ttft_ms,
    });
  }
  for (const v of verifList) {
    const key = (v.modelSlug || "").trim().toLowerCase();
    if (!key || key === "unknown") continue;
    const vLow = (v.verdict || "").trim().toLowerCase();
    const status: ModelKeyProof["status"] = ["authentic", "verified_live", "pass"].includes(vLow)
      ? "passed"
      : ["fake", "downgraded", "suspect", "fail"].includes(vLow)
        ? "failed"
        : "http_only";
    pushKeyProof(key, {
      status,
      verdict: vLow,
      iqPassed: v.iqPassed ?? null,
      iqTotal: v.iqTotal ?? null,
      ttftMs: v.ttftMs ?? null,
      cachePct: v.cacheHitRate != null ? Math.round(v.cacheHitRate * 100) : null,
    });
  }
  const getModelPerf = (slug?: string | null, canonical?: string | null) => {
    if (!perfByModel.length) return null;
    const s1 = (slug || "").trim().toLowerCase();
    const s2 = (canonical || "").trim().toLowerCase();
    return (
      perfByModel.find((m) => {
        const mk = m.model.trim().toLowerCase();
        return Boolean(mk) && (mk === s1 || mk === s2);
      }) ?? null
    );
  };
  const getModelEvidence = (slug?: string | null, canonical?: string | null) => {
    const s1 = (slug || "").trim().toLowerCase();
    const s2 = (canonical || "").trim().toLowerCase();
    const matchName = (val?: string | null) => {
      const k = (val || "").trim().toLowerCase();
      return Boolean(k) && (k === s1 || k === s2);
    };
    return {
      spots: (observations?.spots ?? []).filter((s) => matchName(s.model_slug)),
      verifs: verifList.filter((v) => matchName(v.modelSlug)),
    };
  };
  const renderModelPerfBadge = (slug?: string | null, canonical?: string | null) => {
    const hit = getModelPerf(slug, canonical);
    if (!hit || hit.reqs === 0) return null;
    const srTxt = hit.sr != null && hit.sr > 0 && hit.sr <= 100 ? `${Number(hit.sr.toFixed(1))}%` : "";
    const latTxt = hit.ttftSec != null && hit.ttftSec > 0 ? `${hit.ttftSec}s` : "";
    const tpsTxt = hit.tps != null && hit.tps > 0 ? `${Number(hit.tps.toFixed(1))}t/s` : "";
    const bits = [srTxt, latTxt, tpsTxt].filter(Boolean).join(" · ");
    if (!bits) return null;
    return (
      <span
        className="inline-block max-w-full truncate rounded bg-blue-50 px-1.5 py-[1px] font-mono text-[10px] font-semibold text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/80 tnum"
        title={`本模型 24h 公开调用记录：${bits}${hit.reqs != null && hit.reqs > 0 ? ` · ${hit.reqs} 次样本` : ""}`}
      >
        24h {bits}
      </span>
    );
  };
  const renderModelKeyBadge = (slug?: string | null, canonical?: string | null, rowGroup?: string | null) => {
    const k1 = (slug || "").trim().toLowerCase();
    const k2 = (canonical || "").trim().toLowerCase();
    const candidates = [...((k1 && keyProofMap.get(k1)) || []), ...((k2 && keyProofMap.get(k2)) || [])];
    if (candidates.length === 0) return null;
    const normGroup = (rowGroup || "default").trim().toLowerCase();
    const exactMatch =
      candidates.find((c) => !c.groupName || c.groupName.trim().toLowerCase() === normGroup) ?? null;
    const proof = exactMatch ?? candidates[0];
    if (!proof) return null;
    const isCrossGroup = Boolean(
      !exactMatch && proof.groupName && proof.groupName.trim().toLowerCase() !== normGroup,
    );
    const iqTxt =
      proof.iqPassed != null && proof.iqTotal != null && proof.iqTotal > 0
        ? `IQ ${proof.iqPassed}/${proof.iqTotal}`
        : proof.iqScore != null
          ? `IQ ${proof.iqScore}`
          : proof.authScore != null
            ? `真实度 ${proof.authScore}`
            : "";
    if (proof.status === "failed") {
      return (
        <span
          className="inline-flex items-center gap-0.5 whitespace-nowrap rounded bg-rose-50 px-1.5 py-[1px] text-[10px] font-bold leading-tight text-rose-700 ring-1 ring-rose-200/85 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800"
          title="检测到该模型实测未通过、疑似降智或套壳异常"
        >
          <ShieldAlert className="h-2.5 w-2.5 shrink-0" />
          <span>
            {proof.verdict === "fake" ? "疑似套壳" : proof.verdict === "downgraded" ? "疑似降智" : "验真未通过"}
          </span>
        </span>
      );
    }
    if (proof.status === "http_only") {
      return (
        <span
          className="inline-flex items-center gap-0.5 whitespace-nowrap rounded bg-slate-100 px-1.5 py-[1px] text-[10px] font-medium leading-tight text-slate-600 ring-1 ring-slate-200/85 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700"
          title="仅接口请求返回正常，尚未通过智商或真伪指纹核验"
        >
          <KeyRound className="h-2.5 w-2.5 shrink-0" />
          <span>仅HTTP连通·待验真</span>
        </span>
      );
    }
    return (
      <span
        className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-[1px] text-[10px] font-bold leading-tight ${
          isCrossGroup
            ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200/85 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800"
            : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/85 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800"
        }`}
        title={
          isCrossGroup
            ? `实测记录来自「${proof.groupName}」分组，当前分组「${rowGroup || "default"}」未单独核验`
            : `已通过智商/真伪指纹实测${iqTxt ? `（${iqTxt}）` : ""}`
        }
      >
        <KeyRound className="h-2.5 w-2.5 shrink-0" />
        <span>
          {isCrossGroup
            ? `他组真模型(${proof.groupName})`
            : iqTxt
              ? `真模型 · ${iqTxt}`
              : "真模型 · 指纹已验"}
        </span>
      </span>
    );
  };

  // Flat hairline 3-col expanded details inside quote rows (zero nested cards)
  const renderQuoteExpandedPanel = (
    r: {
      model_slug: string;
      canonical: string;
      raw_model_name?: string | null;
      rawModelName?: string | null;
      group_name: string;
      lane: string;
      kind: string;
      input_cny: number | null;
      output_cny: number | null;
      cache_cny: number | null;
      call_cny: number | null;
      monthly_cny: number | null;
      protocols?: string[];
      channelTags?: ChannelTagId[];
    },
    rowProtos: Array<{ key: string; label: string; cls: string; tip: string }>,
    copyModelId: string,
    isAliasDiff: boolean,
  ) => {
    const perf = getModelPerf(r.model_slug, r.canonical);
    const { spots: rowSpots, verifs: rowVerifs } = getModelEvidence(r.model_slug, r.canonical);
    const matchedGroup =
      station.groups.find((g) => g.name.trim().toLowerCase() === r.group_name.trim().toLowerCase()) ?? null;
    return (
      <div className="grid grid-cols-1 gap-px bg-slate-200/75 text-[11px] text-slate-600 md:grid-cols-3 dark:bg-slate-800 dark:text-slate-300 tnum">
        {/* Col 1: Group Policy, Alias & Protocol Support */}
        <div className="space-y-1 bg-slate-50/90 px-3 py-2.5 dark:bg-slate-950/70">
          <div className="font-semibold text-slate-800 dark:text-slate-100">分组规则与接口契约</div>
          <div>
            分组：<span className="font-mono font-semibold text-slate-800 dark:text-slate-200">{r.group_name || "default"}</span>
            {matchedGroup ? ` · 倍率 ×${matchedGroup.ratio}` : ""}
            {r.lane === "caveat" ? " · 特惠/限流提示组" : " · 常规主力组"}
          </div>
          <div>
            接口调用 ID：
            <span className={`font-mono font-semibold ${isAliasDiff ? "text-amber-700 dark:text-amber-300" : "text-slate-800 dark:text-slate-200"}`}>
              {copyModelId}
            </span>
            {isAliasDiff ? "（与标准名不同，已自动带入原站ID）" : ""}
          </div>
          {matchedGroup?.desc && (
            <div className="text-[10.5px] text-slate-500 dark:text-slate-400">分组说明：{matchedGroup.desc}</div>
          )}
          {matchedGroup?.caveats && matchedGroup.caveats.length > 0 && (
            <div className="text-[10.5px] font-medium text-amber-800 dark:text-amber-300">
              留意限制：{matchedGroup.caveats.join("；")}
            </div>
          )}
          {rowProtos.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              <span className="text-[10px] text-slate-400">协议：</span>
              {rowProtos.map((p) => (
                <span key={p.key} className={`rounded px-1 py-0.5 text-[9.5px] font-semibold ${p.cls}`}>
                  {p.label}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Col 2: 24h Model Telemetry */}
        <div className="space-y-1 bg-slate-50/90 px-3 py-2.5 dark:bg-slate-950/70">
          <div className="font-semibold text-slate-800 dark:text-slate-100">24h 模型实况承载</div>
          {perf ? (
            <>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                {perf.sr != null && (
                  <span className={perf.sr >= 90 ? "font-bold text-emerald-700 dark:text-emerald-400" : "font-bold text-amber-700 dark:text-amber-300"}>
                    成功率 {Math.round(perf.sr * 10) / 10}%
                  </span>
                )}
                {perf.ttftSec != null && <span>首字 {perf.ttftSec}s</span>}
                {perf.tps != null && <span>速度 {perf.tps} t/s</span>}
                {perf.reqs != null && <span className="text-slate-400">样本 {perf.reqs} 次</span>}
              </div>
              {perf.recentBars && perf.recentBars.length > 0 && (
                <div className="pt-1">
                  <div className="mb-0.5 text-[10px] text-slate-400">最近时段成功率脉冲</div>
                  <div className="flex items-end gap-[2px]">
                    {perf.recentBars.slice(-16).map((val, bi) => (
                      <span
                        key={bi}
                        title={`${val}%`}
                        className={`h-3.5 w-1.5 rounded-full ${
                          val >= 90 ? "bg-emerald-500" : val >= 60 ? "bg-amber-400" : "bg-rose-500"
                        }`}
                      />
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="text-slate-400">
              暂无单模型 24h 实况记录；可参考站级心跳或点「实测」发起探测。
            </div>
          )}
        </div>

        {/* Col 3: Key IQ, Fingerprint & Multi-Source Probes */}
        <div className="space-y-1 bg-slate-50/90 px-3 py-2.5 dark:bg-slate-950/70">
          <div className="font-semibold text-slate-800 dark:text-slate-100">
            Key 指纹 &amp; 外部实测 ({rowSpots.length + rowVerifs.length} 条)
          </div>
          {rowSpots.length > 0 || rowVerifs.length > 0 ? (
            <div className="space-y-1">
              {rowSpots.slice(0, 2).map((s, si) => {
                const ok = s.ok === 0 ? false : s.passed === 1 || (s.ok === 1 && s.passed !== 0);
                return (
                  <div key={`qs-${si}`} className="flex flex-wrap items-center justify-between gap-1 text-[10.5px]">
                    <span className={ok ? "font-semibold text-emerald-700 dark:text-emerald-400" : "font-semibold text-rose-600"}>
                      {ok ? "通过" : "未通过"} · {s.source_kind}
                    </span>
                    <span>
                      {s.iq_score != null ? `IQ ${s.iq_score}` : ""}
                      {s.authenticity_score != null ? ` · 真伪 ${s.authenticity_score}` : ""}
                      {s.ttft_ms != null ? ` · ${s.ttft_ms}ms` : ""}
                    </span>
                  </div>
                );
              })}
              {rowVerifs.slice(0, 2).map((v, vi) => {
                const vm = VERIF_VERDICT_ZH[(v.verdict || "").toLowerCase()];
                return (
                  <div key={`qv-${vi}`} className="text-[10.5px]">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      {VERIF_SRC_LABELS[v.sourceName] || v.sourceName}
                    </span>
                    {" · "}
                    <span>{vm?.label || v.verdict}</span>
                    {v.iqPassed != null && v.iqTotal != null ? ` · IQ ${v.iqPassed}/${v.iqTotal}` : ""}
                    {v.cacheHitRate != null ? ` · 缓存 ${Math.round(v.cacheHitRate * 100)}%` : ""}
                    {v.summary ? <div className="truncate text-slate-400">{v.summary}</div> : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="text-slate-400">
              暂缺该模型的独立 Key 指纹记录，可在顶部使用「测 Key」进行实时检验。
            </div>
          )}
        </div>
      </div>
    );
  };

  // Top KPI strip computed concrete facts (zero cryptic jargon, zero "1/7" red boxes)
  const kpiUptimeHint = peakValid
    ? `晚20-24点 ${fmtRateCompact(tod!.peakRate!)}%${tod!.peakMedianMs ? ` · ${Math.round(tod!.peakMedianMs)}ms` : ""}`
    : statusPageUptime24h != null
      ? `状态页 24h ${fmtRateCompact(statusPageUptime24h)}%`
      : totalChecks > 0
        ? `近7天 ${okChecks}/${totalChecks} 次`
        : "巡检持续采样中";

  const kpiModelHint = [
    station.modelCount > 0 ? `公开 ${station.modelCount} 款` : "",
    verifiedCount > 0
      ? `实测可调 ${verifiedCount} 款`
      : station.groupCount > 0
        ? `${station.groupCount} 个分组`
        : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const kpiMoneyPrimary = (() => {
    if (observedBonusUsd != null) {
      return {
        kind: "bonus" as const,
        node: (
          <span className="text-emerald-700 dark:text-emerald-300">
            注册送 ${usdCreditFmt.format(observedBonusUsd)}
          </span>
        ),
      };
    }
    if (declaredBonusUsd != null) {
      return {
        kind: "bonus" as const,
        node: (
          <span className="text-amber-700 dark:text-amber-300">
            标称送 ${usdCreditFmt.format(declaredBonusUsd)}
          </span>
        ),
      };
    }
    if (effectiveMinTopupCny != null) {
      return {
        kind: "minTopup" as const,
        node: (
          <span
            className={
              effectiveMinTopupCny <= 10
                ? "text-emerald-700 dark:text-emerald-300"
                : effectiveMinTopupCny >= 50
                  ? "text-amber-700 dark:text-amber-300"
                  : "text-slate-900 dark:text-white"
            }
          >
            最低 ¥{Number(effectiveMinTopupCny.toFixed(2))} 起充
          </span>
        ),
      };
    }
    if (station.topupPrice != null && Number.isFinite(station.topupPrice) && station.topupPrice > 0) {
      return {
        kind: "rate" as const,
        node: (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span className="font-mono">¥{Number(station.topupPrice.toFixed(2))} = $1</span>
            <span
              title={rateVerifBadge.title}
              className={`inline-flex items-center rounded border px-1.5 py-px text-[10px] font-medium ${rateVerifBadge.cls}`}
            >
              {rateVerifBadge.label}
            </span>
          </span>
        ),
      };
    }
    if (station.hasFree) {
      return {
        kind: "free" as const,
        node: <span className="text-sky-700 dark:text-sky-300">含免费模型可试</span>,
      };
    }
    if (noticeMentionsBonus) {
      return {
        kind: "notice" as const,
        node: <span className="text-[14px] text-slate-700 dark:text-slate-200">详见下方站方公告</span>,
      };
    }
    return {
      kind: "none" as const,
      node: <span className="text-[14px] text-slate-400">以官网充值页为准</span>,
    };
  })();

  const kpiMoneyHint = [
    kpiMoneyPrimary.kind !== "minTopup" && effectiveMinTopupCny != null
      ? `最低 ¥${Number(effectiveMinTopupCny.toFixed(2))} 起充`
      : "",
    kpiMoneyPrimary.kind !== "rate" && station.topupPrice != null && station.topupPrice > 0
      ? `¥${Number(station.topupPrice.toFixed(2))} = $1`
      : "",
    allPayChips.length > 0 ? allPayChips.slice(0, 3).join(" / ") : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const kpiInfraHint = [
    ageText,
    rankText,
    !ageText || !rankText ? cdnLabel : null,
    !ageText && !rankText ? countryLabel : null,
  ]
    .filter(Boolean)
    .join(" · ");

  // Group matrix pagination (compact wrapping, up to 8 by default)
  const selectedGroupIdx = selectedGroupName
    ? station.groups.findIndex((g) => g.name === selectedGroupName)
    : -1;
  const showAllGroups = groupsExpanded || selectedGroupIdx >= 8;
  const visibleGroups = showAllGroups ? station.groups : station.groups.slice(0, 8);
  const activeGroupObj = selectedGroupName
    ? station.groups.find((g) => g.name === selectedGroupName) ?? null
    : null;

  // Evidence table / verification list slicing
  const visiblePerfModels = perfModelsExpanded ? perfByModel : perfByModel.slice(0, 10);
  const visibleVerifs = verifsExpanded ? verifList : verifList.slice(0, 6);
  const hasCoreEvidenceBands = Boolean(
    radarCapBadges.length > 0 ||
      topScenarioNotes.length > 0 ||
      todSlots.length > 0 ||
      history90dItems.length > 0 ||
      perfByModel.length > 0 ||
      verifList.length > 0 ||
      effectiveClusterSize ||
      hasChannelMonitors,
  );

  const enterpriseSupportText =
    [
      hiddenCosts.hasInvoice && "发票",
      hiddenCosts.hasContract && "合同",
      hiddenCosts.hasSla && "服务协议",
    ]
      .filter(Boolean)
      .join(" / ") || "暂无登记";

  const shareSourceTag: SiteHealthSourceTag =
    verificationLayers?.layers?.t3?.done ||
    (passport?.rateGrade === "L-A" && !passport?.rateExpired)
      ? "实付已核"
      : verifList.some((v) => v.sourceName === "merchant_sponsored")
        ? "站长送测"
        : verifList.some((v) => v.sourceName === "community_byok")
          ? "社区观察"
          : "公开监测";

  const safePublicHostLabel = isMaskedDomain(station.domain)
    ? station.domain
    : station.siteToken || (rawParam.startsWith("rp_") ? rawParam : "已脱敏站点");

  const shareCardStation = {
    displayName: station.name,
    safeHostLabel: safePublicHostLabel,
    siteToken: station.siteToken || (rawParam.startsWith("rp_") ? rawParam : ""),
    uptime30d: station.uptime30d ?? null,
    peakUptime: peakValid ? tod!.peakRate! : null,
    modelCount: station.modelCount ?? null,
    sourceTag: shareSourceTag,
    snapshotDate: (station.fetchedAt || "").slice(0, 10) || new Date().toISOString().slice(0, 10),
  };

  const anchorItems: Array<{ id: SectionId; label: string; count?: number }> = [
    { id: "sec-dossier", label: "站点档案与线路" },
    { id: "sec-quotes", label: "模型报价", count: quotesQ.data?.pagination.total || station.modelCount },
    { id: "sec-evidence", label: "实测与 24h 表现", count: evidenceCount },
    { id: "sec-history", label: isBadgeDossierMode ? "走势与评价" : "走势与平替评价", count: reviewSummary.count },
  ];

  return (
    <div className="min-w-0 max-w-full [overflow-wrap:anywhere] space-y-3 pb-12">
      {/* Unified Top Command Header + On-Demand Inline Quick-Key Form + 4-Col Concrete KPI Strip */}
      <section className="min-w-0 overflow-visible rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900">
        <V3PageHeader
          title={station.name}
          className="[&>div>div]:max-w-full"
          leading={
            <ScoreRingGauge score={station.score} isWarn={isWarn} size={34} title={unifiedRating.tooltip} />
          }
          subtitle={
            <span className="tnum">
              更新 {formatRelativeTime(station.fetchedAt)}
              {loginGroupsCount > 0 && ` · 登录可选 ${loginGroupsCount} 组`}
              {verifiedCount > 0 && ` · 实测可调 ${verifiedCount} 款`}
              {weekTokInfo && (
                <span
                  className={`whitespace-nowrap ${weekTokInfo.outlier ? "text-slate-400 dark:text-slate-500" : ""}`}
                  title={SITE_WEEK_TOKENS_TIP}
                >
                  {" · "}
                  {weekTokInfo.outlier ? "站方自报周量异常（未采信）" : `站称周用 ${weekTokInfo.text} Token`}
                </span>
              )}
            </span>
          }
          meta={
            <>
              <span
                className={`inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-medium ${
                  station.status === "active"
                    ? "border-emerald-200/80 bg-emerald-50/80 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300"
                    : station.status === "gateway"
                      ? "border-blue-200/80 bg-blue-50/80 text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/50 dark:text-blue-300"
                      : "border-rose-200/80 bg-rose-50/80 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/50 dark:text-rose-300"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    station.status === "active"
                      ? "bg-emerald-500"
                      : station.status === "gateway"
                        ? "bg-blue-500"
                        : "bg-rose-500"
                  }`}
                />
                <span className="min-w-0 truncate font-mono">{effectiveDomain}</span>
                {showMaskUnlock && (
                  <button
                    type="button"
                    disabled={revealing}
                    onClick={() => void handleUnlockDomain()}
                    title="为防抓取仅展示脱敏域名，点击可解锁完整真实地址"
                    className="inline-flex items-center gap-0.5 font-sans font-semibold text-blue-600 hover:underline disabled:opacity-50 dark:text-blue-300"
                  >
                    <Unlock className="h-2.5 w-2.5" />
                    {revealing ? "解锁中" : "解锁"}
                  </button>
                )}
              </span>
              <PartnerTierBadge tier={stationPartnerTier} />
              <AuthenticityShieldPill
                state={shieldState}
                compact
                onClick={() => scrollToSection("sec-evidence")}
              />
              {ageText && (
                <span className="inline-flex items-center whitespace-nowrap rounded-full border border-slate-200/85 bg-slate-50/80 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300">
                  {ageText}
                </span>
              )}
              {rankText && (
                <span className="inline-flex items-center whitespace-nowrap rounded-full border border-slate-200/85 bg-slate-50/80 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300">
                  全球 {rankText}
                </span>
              )}
              {gift && (
                <span
                  title={gift.title}
                  className={`max-w-full truncate rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ring-1 tnum ${gift.chipCls}`}
                >
                  {gift.label}
                </span>
              )}
              {station.priceZone === "extreme-low-risk" && (
                <span
                  className="inline-flex items-center gap-0.5 rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-800 ring-1 ring-amber-300/70 dark:bg-amber-950/60 dark:text-amber-300"
                  title={PRICE_ZONE_META["extreme-low-risk"].description}
                >
                  <AlertTriangle className="h-2.5 w-2.5" /> 极低价需核实
                </span>
              )}
              {isWarn && (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-50 px-2 py-0.5 text-[10.5px] font-bold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                  <ShieldAlert className="h-2.5 w-2.5" /> 风险预警
                </span>
              )}
              {probeFails.length > 0 && (
                <button
                  type="button"
                  onClick={() => scrollToSection("sec-evidence")}
                  className="inline-flex items-center gap-0.5 rounded-full border border-rose-200/90 bg-rose-50/85 px-2 py-0.5 text-[10.5px] font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-800/70 dark:bg-rose-950/60 dark:text-rose-300"
                >
                  <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                  <span>{probeFails[0]}</span>
                </button>
              )}
            </>
          }
          actions={
            <>
              <button
                type="button"
                onClick={handleOpenWindowForKey}
                className="inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-blue-600 px-3 py-1 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700"
              >
                <Zap className="h-3.5 w-3.5 shrink-0" />
                <span>站内开窗建 Key</span>
              </button>
              <button
                type="button"
                onClick={openFocusedKeyTester}
                className="inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1 text-[12px] font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
              >
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span>测 Key</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (showQuickKeyForm) {
                    setQuickKeyOpen(false);
                    if (quickKeyMsg) setQuickKeyMsg(null);
                  } else {
                    setQuickKeyOpen(true);
                  }
                }}
                aria-expanded={showQuickKeyForm}
                className={`inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                  showQuickKeyForm
                    ? "border-blue-300 bg-blue-50/80 text-blue-700 dark:border-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
                    : "border-slate-200/90 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                }`}
              >
                <KeyRound className="h-3.5 w-3.5 shrink-0" />
                <span>贴 Key 配端</span>
                {showQuickKeyForm ? (
                  <ChevronUp className="h-3 w-3 shrink-0" />
                ) : (
                  <ChevronDown className="h-3 w-3 shrink-0" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setShareModalOpen(true)}
                className="inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-600 dark:hover:text-blue-300"
              >
                <Share2 className="h-3.5 w-3.5 shrink-0" />
                <span>分享卡 / 徽章</span>
              </button>
              <details ref={moreMenuRef} className="relative">
                <summary className="inline-flex min-h-[32px] cursor-pointer list-none items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-700 transition-colors hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 [&::-webkit-details-marker]:hidden">
                  <span>更多操作</span>
                  <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                </summary>
                <div className="absolute right-0 z-30 mt-1.5 w-44 divide-y divide-slate-100 rounded-xl border border-slate-200/95 bg-white py-1 text-[12px] shadow-lg dark:divide-slate-800 dark:border-slate-700 dark:bg-slate-900">
                  <div className="py-0.5">
                    {hasUnlockedDomain && deepTokenUrl ? (
                      <a
                        href={deepTokenUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={closeMoreMenu}
                        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 hover:text-blue-600 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <span>直达令牌页</span>
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-70" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        disabled={revealing}
                        onClick={() => {
                          closeMoreMenu();
                          void handleUnlockDomain();
                        }}
                        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left font-medium text-slate-700 hover:bg-slate-50 hover:text-blue-600 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <span>{revealing ? "解锁中…" : "直达令牌页"}</span>
                        <Unlock className="h-3.5 w-3.5 shrink-0 opacity-70" />
                      </button>
                    )}
                    <Link
                      href={buildSiteSetupHref(primaryModelSlug, primaryRawModel, selectedGroupName)}
                      onClick={closeMoreMenu}
                      className="flex w-full items-center gap-2 px-3 py-1.5 font-medium text-emerald-700 hover:bg-emerald-50/70 dark:text-emerald-300 dark:hover:bg-emerald-950/40"
                    >
                      <Wrench className="h-3.5 w-3.5 shrink-0" />
                      <span>配客户端</span>
                    </Link>
                    <Link
                      href={buildSitePlaygroundHref(primaryModelSlug, primaryRawModel, selectedGroupName)}
                      onClick={closeMoreMenu}
                      className="flex w-full items-center gap-2 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 hover:text-blue-600 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <FlaskConical className="h-3.5 w-3.5 shrink-0" />
                      <span>实测</span>
                    </Link>
                  </div>
                  <div className="py-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        appStore.saveQuickSiteToVault({
                          domain: siteId,
                          name: station.name,
                          siteToken: station.siteToken,
                          baseUrl: showMaskUnlock || isMaskedDomain(baseUrl) ? undefined : baseUrl,
                          model: primaryModelSlug || undefined,
                          group: selectedGroupName || undefined,
                        });
                        closeMoreMenu();
                      }}
                      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left font-medium hover:bg-slate-50 dark:hover:bg-slate-800 ${
                        isSavedInVault
                          ? "text-amber-700 dark:text-amber-300"
                          : "text-slate-700 dark:text-slate-200"
                      }`}
                    >
                      <Star className={`h-3.5 w-3.5 shrink-0 ${isSavedInVault ? "fill-amber-500 text-amber-500" : ""}`} />
                      <span>{isSavedInVault ? "已存这家" : "存这家"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        handleToggleCompare();
                        closeMoreMenu();
                      }}
                      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left font-medium hover:bg-slate-50 dark:hover:bg-slate-800 ${
                        isCmp
                          ? "text-blue-700 dark:text-blue-300"
                          : "text-slate-700 dark:text-slate-200"
                      }`}
                    >
                      <Scale className="h-3.5 w-3.5 shrink-0" />
                      <span>{isCmp ? "已加入对比" : "+对比"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={revealing}
                      onClick={() => {
                        closeMoreMenu();
                        void handleOutboundVisit("visit");
                      }}
                      className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left font-medium text-slate-700 hover:bg-slate-50 hover:text-blue-600 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <span>去官网</span>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-70" />
                    </button>
                  </div>
                </div>
              </details>
            </>
          }
        />

        {/* On-Demand Compact 1-Line Quick-Key Form (inside header block, zero extra page box) */}
        {showQuickKeyForm && (
          <div className="border-b border-slate-100 bg-slate-50/55 px-3.5 py-2.5 sm:px-4 dark:border-slate-800 dark:bg-slate-950/35">
            <form onSubmit={(e) => void handleQuickKeyIngest(e)} className="space-y-1.5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="relative min-w-0 flex-1">
                  <input
                    type={quickKeyVisible ? "text" : "password"}
                    value={quickKeyInput}
                    onChange={(e) => {
                      setQuickKeyInput(e.target.value);
                      if (quickKeyMsg) setQuickKeyMsg(null);
                    }}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="贴入你在该站创建的 API Key（sk-...），仅存本地加密密码本并 3 秒验真配端"
                    aria-label="贴入站点 API Key"
                    className="min-h-[34px] w-full rounded-lg border border-slate-200/90 bg-white py-1.5 pl-3 pr-9 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => setQuickKeyVisible((v) => !v)}
                    aria-label={quickKeyVisible ? "隐藏 Key" : "显示 Key"}
                    className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    {quickKeyVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                {station.groups.length > 0 && (
                  <select
                    value={quickKeyGroup}
                    onChange={(e) => setQuickKeyGroup(e.target.value)}
                    aria-label="选择 Key 所属分组"
                    className="min-h-[34px] w-full shrink-0 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-blue-500 focus:outline-none sm:w-44 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <option value="">分组（可选）</option>
                    {station.groups.map((g) => (
                      <option key={g.name} value={g.name}>
                        {g.name} (×{g.ratio})
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="submit"
                  disabled={quickKeyBusy}
                  className="inline-flex min-h-[34px] w-full shrink-0 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60 sm:w-auto dark:bg-emerald-600 dark:hover:bg-emerald-500"
                >
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                  <span>{quickKeyBusy ? "处理中…" : "验真并配端"}</span>
                </button>
              </div>
              {quickKeyMsg && (
                <p
                  role={quickKeyMsg.tone === "error" ? "alert" : "status"}
                  className={`text-[11.5px] ${
                    quickKeyMsg.tone === "error"
                      ? "text-rose-600 dark:text-rose-400"
                      : "text-emerald-700 dark:text-emerald-300"
                  }`}
                >
                  {quickKeyMsg.text}
                </p>
              )}
              {!companionExtVersion && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  <span>安装 60KB 中转雷达伴侣，可免切站直接在站内一键建 Key 并同步余额</span>
                  <button
                    type="button"
                    onClick={() => appStore.setExtInstallModalOpen(true)}
                    className="shrink-0 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                  >
                    安装伴侣 →
                  </button>
                </div>
              )}
            </form>
          </div>
        )}

        {/* 4-Column Concrete KPI Strip (flat hairline cells, plain Chinese, zero 1/7 red boxes) */}
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-b-xl bg-slate-100 lg:grid-cols-4 dark:bg-slate-800 tnum">
          {/* KPI 1: 30-Day Uptime & Evening Peak */}
          <div className="min-w-0 bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              30 天可达率 &amp; 晚高峰
            </div>
            <div className="mt-1 flex items-center gap-2">
              <button
                type="button"
                onClick={() => scrollToSection("sec-evidence")}
                className="inline-flex items-center gap-2 text-left text-[16px] font-semibold leading-tight text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
              >
                <span>{station.uptime30d == null ? "待采样" : `${Math.round(station.uptime30d)}%`}</span>
                <HeartbeatBarChart hbStrip={station.hbStrip || ""} muted={isStaleSnapshot} />
              </button>
            </div>
            <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400" title={kpiUptimeHint}>
              {kpiUptimeHint}
            </div>
          </div>

          {/* KPI 2: Response Speed & Model Scale */}
          <div className="min-w-0 bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              响应速度 &amp; 模型规模
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[15px] font-semibold leading-tight text-slate-900 dark:text-white">
              {station.medianMs ? (
                <LatencyBadge medianMs={station.medianMs} muted={isStaleSnapshot} />
              ) : station.verifTtftMs ? (
                <LatencyBadge medianMs={null} ttftMs={station.verifTtftMs} tps={station.verifTps} />
              ) : (
                <span className="text-[14px] text-slate-400">待采样</span>
              )}
              {station.p90Ms != null && Number.isFinite(station.p90Ms) && station.p90Ms > 0 && (
                <span className="font-mono text-[11px] font-normal text-slate-400">
                  P90 {Math.round(station.p90Ms)}ms
                </span>
              )}
            </div>
            <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400" title={kpiModelHint || undefined}>
              {kpiModelHint || "模型目录监测中"}
            </div>
          </div>

          {/* KPI 3: Bonus, Min Top-up & Exchange Rate */}
          <div className="min-w-0 bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              赠金 · 起充 · 汇率
            </div>
            <div className="mt-1 truncate text-[15px] font-semibold leading-tight text-slate-900 dark:text-white">
              {kpiMoneyPrimary.node}
            </div>
            <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400" title={kpiMoneyHint || undefined}>
              {kpiMoneyHint || (noticeMentionsBonus ? "活动细则见下方站方公告" : "支付方式见下方开户底细")}
            </div>
          </div>

          {/* KPI 4: Price Level & Tenure/Infra */}
          <div className="min-w-0 bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              价格水平 &amp; 资历线路
            </div>
            <div className="mt-1 flex items-center text-[15px] font-semibold leading-tight">
              <ReferencePrice pct={station.offPct} guarded={rateGuardedOrExpired} />
            </div>
            <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400" title={kpiInfraHint || undefined}>
              {kpiInfraHint || "资历与线路持续收录中"}
            </div>
          </div>
        </div>
      </section>

      {revealErr && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200/85 bg-amber-50/85 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          <span>{revealErr}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => appStore.setAuthModalOpen(true)}
              className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-amber-700"
            >
              免费登录提额
            </button>
            <button
              type="button"
              onClick={() => setRevealErr("")}
              className="rounded p-1 text-amber-700 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/50"
              aria-label="关闭提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Sticky Clean Section Anchor Bar (all 4 sections stay rendered, smooth-scroll on click) */}
      <nav aria-label="档案目录" className="rp-no-print sticky top-[56px] z-20">
        <div className="rp-no-scrollbar flex items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/90 bg-white/95 px-2 py-1.5 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/95">
          {anchorItems.map((item) => {
            const active = activeSection === item.id;
            const showCount = typeof item.count === "number" && item.count > 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => scrollToSection(item.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-[12px] transition-colors tnum ${
                  active
                    ? "bg-blue-50 font-semibold text-blue-700 dark:bg-blue-950/65 dark:text-blue-300"
                    : "font-medium text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/80 dark:hover:text-white"
                }`}
              >
                <span>{item.label}</span>
                {showCount && (
                  <span
                    className={`rounded px-1 text-[10px] font-mono leading-tight ${
                      active
                        ? "bg-blue-100/90 text-blue-700 dark:bg-blue-900/70 dark:text-blue-200"
                        : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                    }`}
                  >
                    {item.count!.toLocaleString()}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* ===================================================================== */}
      {/* SECTION 1: 站点完整档案与技术底细 (Single flat panel, ZERO nested cards) */}
      {/* ===================================================================== */}
      <section
        id="sec-dossier"
        aria-label="站点完整档案与技术底细"
        className="scroll-mt-[112px] min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <V3SectionHeader
          title="站点完整档案与技术底细"
          right={
            station.dossier?.lastAnnouncementAt ? (
              <span className="text-[11px] text-slate-400 tnum">
                公告更新 {station.dossier.lastAnnouncementAt}
              </span>
            ) : null
          }
        />

        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {/* Band A: Money, Onboarding & Support (3-col hairline grid) */}
          <div className="grid grid-cols-1 gap-px bg-slate-100 lg:grid-cols-3 dark:bg-slate-800">
            {/* Band A Col 1: Bonus & Trial */}
            <div className="min-w-0 space-y-1.5 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                赠金与试用
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[12px] tnum">
                {observedBonusUsd != null && (
                  <span
                    title={observed?.title}
                    className="inline-flex items-center rounded-md border border-emerald-200/85 bg-emerald-50/80 px-2 py-0.5 font-mono text-[11.5px] font-semibold text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/55 dark:text-emerald-300"
                  >
                    注册送 ${usdCreditFmt.format(observedBonusUsd)}（实测）
                  </span>
                )}
                {showSeparateDeclaredBonus && declaredBonusUsd != null && (
                  <span
                    title={declared?.title}
                    className="inline-flex items-center rounded-md border border-amber-200/85 bg-amber-50/85 px-2 py-0.5 font-mono text-[11.5px] font-semibold text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300"
                  >
                    标称送 ${usdCreditFmt.format(declaredBonusUsd)}
                  </span>
                )}
                {hasCheckin && (
                  <span
                    title={CHECKIN_TIP}
                    className="inline-flex items-center rounded-md border border-slate-200/85 bg-slate-50/80 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200"
                  >
                    每日签到可领
                  </span>
                )}
                {station.hasFree && (
                  <span className="inline-flex items-center rounded-md border border-sky-200/85 bg-sky-50/80 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:border-sky-800/75 dark:bg-sky-950/50 dark:text-sky-300">
                    含免费模型可 0 元试
                  </span>
                )}
                {station.dossier?.subscriptionEnabled && (
                  <span className="inline-flex items-center rounded-md border border-violet-200/85 bg-violet-50/75 px-2 py-0.5 text-[11px] font-medium text-violet-700 dark:border-violet-800/75 dark:bg-violet-950/50 dark:text-violet-300">
                    支持包月/周卡
                  </span>
                )}
                {observedBonusUsd == null && !showSeparateDeclaredBonus && !hasCheckin && !station.hasFree && (
                  noticeMentionsBonus ? (
                    <button
                      type="button"
                      onClick={() =>
                        document.getElementById("sec-dossier-notice")?.scrollIntoView({ behavior: "smooth", block: "center" })
                      }
                      className="text-left text-[12px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                    >
                      站方公告提及活动，见下方公告
                    </button>
                  ) : intelNoticeLocked ? (
                    <span className="text-[12px] text-slate-500 dark:text-slate-400">
                      详见下方站方公告（解锁后可查看全文）
                    </span>
                  ) : (
                    <span className="text-[12px] text-slate-400 dark:text-slate-500">
                      暂未收录赠金（建议先小额充值试跑）
                    </span>
                  )
                )}
              </div>
            </div>

            {/* Band A Col 2: Min Top-up, Exchange Rate & Payments */}
            <div className="min-w-0 space-y-1.5 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900 tnum">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                起充、汇率与支付
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
                {effectiveMinTopupCny != null ? (
                  <span
                    className={`font-semibold ${
                      effectiveMinTopupCny <= 10
                        ? "text-emerald-700 dark:text-emerald-300"
                        : effectiveMinTopupCny >= 50
                          ? "text-amber-700 dark:text-amber-300"
                          : "text-slate-900 dark:text-slate-100"
                    }`}
                  >
                    最低 ¥{Number(effectiveMinTopupCny.toFixed(2))} 起充
                    {effectiveMinTopupCny >= 50 ? "（门槛偏高）" : ""}
                  </span>
                ) : minTopupText ? (
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    最低 {minTopupText} 起充
                  </span>
                ) : (
                  <span className="text-slate-400 dark:text-slate-500">起充额未公开</span>
                )}
                {station.topupPrice != null && Number.isFinite(station.topupPrice) && station.topupPrice > 0 && (
                  <>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      ¥{Number(station.topupPrice.toFixed(2))} = $1
                    </span>
                    <span
                      title={rateVerifBadge.title}
                      className={`inline-flex items-center rounded border px-1.5 py-px text-[10.5px] font-medium ${rateVerifBadge.cls}`}
                    >
                      {rateVerifBadge.label}
                    </span>
                  </>
                )}
              </div>
              {(minTopupExtraNote || bil.stripeUnitPrice != null || bil.usdtRate != null) && (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  {minTopupExtraNote && <span>{minTopupExtraNote}</span>}
                  {bil.stripeUnitPrice != null && <span>Stripe ¥{bil.stripeUnitPrice}/额度</span>}
                  {bil.usdtRate != null && <span>USDT 汇率 {bil.usdtRate}</span>}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {allPayChips.length > 0 ? (
                  <PaymentMethodBadges methods={rawOverviewPayMethods} max={6} />
                ) : (
                  <span className="text-slate-400 dark:text-slate-500">
                    支付方式未收录（进官网充值页确认）
                  </span>
                )}
                {bil.refundPolicy === "refundable" && (
                  <span className="inline-flex items-center rounded-md border border-emerald-200/85 bg-emerald-50/80 px-2 py-0.5 font-semibold text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/55 dark:text-emerald-300">
                    支持退款
                  </span>
                )}
                {(policyRedlineSet.has("no_refund") || bil.refundPolicy === "no_refund") && (
                  <span className="inline-flex items-center rounded-md border border-rose-200/85 bg-rose-50/85 px-2 py-0.5 font-semibold text-rose-700 dark:border-rose-800/75 dark:bg-rose-950/55 dark:text-rose-300">
                    站方明示不退款
                  </span>
                )}
                {supportsInvoice && (
                  <span className="inline-flex items-center rounded-md border border-emerald-200/85 bg-emerald-50/80 px-2 py-0.5 font-medium text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/55 dark:text-emerald-300">
                    支持开票
                  </span>
                )}
                {bil.transferEnabled && (
                  <span className="inline-flex items-center rounded-md border border-slate-200/85 bg-slate-50/80 px-2 py-0.5 font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
                    支持转额度
                  </span>
                )}
              </div>
            </div>

            {/* Band A Col 3: Registration, SINGLE Deduplicated Login Methods & Support Contacts */}
            <div className="min-w-0 space-y-1.5 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                开户门槛、登录与客服直达
              </div>
              {(effectiveRegistrationEnabled !== null ||
                requiresInviteCode ||
                station.dossier?.selfUseMode ||
                onb.affEnabled ||
                effectiveEmailVerify !== null ||
                hasTurnstile) && (
                <div className="flex flex-wrap items-center gap-1 text-[11px]">
                  {effectiveRegistrationEnabled === true && (
                    <span className="inline-flex items-center rounded-md border border-emerald-200/85 bg-emerald-50/80 px-2 py-0.5 font-semibold text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/55 dark:text-emerald-300">
                      开放注册
                    </span>
                  )}
                  {effectiveRegistrationEnabled === false && (
                    <span className="inline-flex items-center rounded-md border border-rose-200/85 bg-rose-50/85 px-2 py-0.5 font-semibold text-rose-700 dark:border-rose-800/75 dark:bg-rose-950/55 dark:text-rose-300">
                      暂停注册
                    </span>
                  )}
                  {requiresInviteCode && (
                    <span className="inline-flex items-center rounded-md border border-amber-200/90 bg-amber-50/85 px-2 py-0.5 font-semibold text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300">
                      需邀请码
                    </span>
                  )}
                  {station.dossier?.selfUseMode && (
                    <span className="inline-flex items-center rounded-md border border-rose-200/85 bg-rose-50/85 px-2 py-0.5 font-semibold text-rose-700 dark:border-rose-800/75 dark:bg-rose-950/55 dark:text-rose-300">
                      自用站
                    </span>
                  )}
                  {onb.affEnabled && (
                    <span className="inline-flex items-center rounded-md border border-blue-200/85 bg-blue-50/80 px-2 py-0.5 font-medium text-blue-700 dark:border-blue-800/75 dark:bg-blue-950/50 dark:text-blue-300">
                      邀请返佣
                    </span>
                  )}
                  {effectiveEmailVerify === true && (
                    <span className="inline-flex items-center rounded-md border border-slate-200/85 bg-slate-50/80 px-2 py-0.5 font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
                      需邮箱验证
                    </span>
                  )}
                  {effectiveEmailVerify === false && (
                    <span className="inline-flex items-center rounded-md border border-emerald-200/80 bg-emerald-50/60 px-2 py-0.5 font-medium text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300">
                      免邮箱验证
                    </span>
                  )}
                  {hasTurnstile && (
                    <span className="inline-flex items-center rounded-md border border-slate-200/85 bg-slate-50/80 px-2 py-0.5 font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
                      人机校验
                    </span>
                  )}
                </div>
              )}
              {displayLoginMethods.length > 0 && (
                <div className="text-[11.5px] leading-snug text-slate-600 dark:text-slate-300">
                  <span className="text-slate-400">登录：</span>
                  {displayLoginMethods.join(" · ")}
                </div>
              )}
              {/* Direct links & copy contacts (privacy-gated before unlock) */}
              {!hasUnlockedDomain ? (
                maskedContactParts.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-slate-500 dark:text-slate-400">
                    <span>已收录 {maskedContactSummary}</span>
                    <button
                      type="button"
                      disabled={revealing}
                      onClick={() => void handleUnlockDomain()}
                      className="inline-flex items-center gap-0.5 font-semibold text-blue-600 hover:underline disabled:opacity-50 dark:text-blue-400"
                    >
                      <Unlock className="h-3 w-3" />
                      <span>{revealing ? "解锁中…" : "解锁直达"}</span>
                    </button>
                  </div>
                ) : station.dossier?.supportGrade === "NONE" ? (
                  <div className="text-[11.5px] font-medium text-rose-600 dark:text-rose-400">
                    未探测到客服群、工单或文档
                  </div>
                ) : null
              ) : intelLinks.length > 0 || intelCopyContacts.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {intelLinks.map((lnk) => (
                    <a
                      key={lnk.key}
                      href={lnk.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 rounded-md border border-slate-200/90 bg-white px-2 py-0.5 text-[11px] font-medium text-blue-700 transition-colors hover:border-blue-300 hover:bg-blue-50/60 dark:border-slate-700 dark:bg-slate-900 dark:text-blue-300"
                    >
                      <span>{lnk.label}</span>
                      <ArrowUpRight className="h-3 w-3 shrink-0" />
                    </a>
                  ))}
                  {intelCopyContacts.map((item) => {
                    const isThisCopied = contactCopyState?.key === item.key && contactCopyState.ok;
                    const isThisFailed = contactCopyState?.key === item.key && !contactCopyState.ok;
                    return (
                      <span
                        key={item.key}
                        className="inline-flex max-w-full items-center gap-1 rounded-md border border-slate-200/85 bg-slate-50/75 px-2 py-0.5 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200"
                      >
                        <span className="shrink-0 text-slate-500 dark:text-slate-400">{item.label}</span>
                        <span className="min-w-0 break-all font-mono font-medium select-all">{item.value}</span>
                        <button
                          type="button"
                          onClick={() => void handleCopyContact(item.key, item.value)}
                          title={isThisFailed ? "浏览器拒绝剪贴板写入，请手动选中复制" : `复制 ${item.label}`}
                          className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-px text-[10px] font-semibold transition-colors ${
                            isThisCopied
                              ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : isThisFailed
                                ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                : "text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/50"
                          }`}
                        >
                          {isThisCopied ? (
                            <>
                              <Check className="h-2.5 w-2.5 shrink-0" />
                              <span>已复制</span>
                            </>
                          ) : isThisFailed ? (
                            <span>失败</span>
                          ) : (
                            <>
                              <Copy className="h-2.5 w-2.5 shrink-0" />
                              <span>复制</span>
                            </>
                          )}
                        </button>
                      </span>
                    );
                  })}
                </div>
              ) : maskedContactParts.length > 0 ? (
                <div className="text-[11.5px] text-slate-500 dark:text-slate-400">
                  已收录 {maskedContactSummary}（可在官网控制台查看）
                </div>
              ) : station.dossier?.supportGrade === "NONE" ? (
                <div className="text-[11.5px] font-medium text-rose-600 dark:text-rose-400">
                  未探测到客服群、工单或文档
                </div>
              ) : null}
            </div>
          </div>

          {/* Band B: Tenure, Infra & Protocols (3-col hairline grid) */}
          <div className="grid grid-cols-1 gap-px bg-slate-100 lg:grid-cols-3 dark:bg-slate-800 tnum">
            {/* Band B Col 1: Tenure, Scale & Engine */}
            <div className="min-w-0 space-y-1.5 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                资历、体量与引擎
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-slate-800 dark:text-slate-100">
                {ageText && <span className="font-semibold">{ageText}</span>}
                {rankText && (
                  <>
                    {ageText && <span className="text-slate-300 dark:text-slate-700">·</span>}
                    <span className="font-semibold">全球 {rankText}</span>
                  </>
                )}
                {engineLabel && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {engineLabel}
                  </span>
                )}
                {!ageText && !rankText && !engineLabel && (
                  <span className="text-slate-400">资历与引擎持续收录中</span>
                )}
              </div>
              {(perf24hSr != null || perf24hReqs != null || totalUsers != null || weekTokInfo) && (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-slate-600 dark:text-slate-300">
                  {perf24hSr != null && perf24hSr > 0 && (
                    <span>
                      24h 成功率{" "}
                      <strong className={perf24hSr >= 95 ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-300"}>
                        {fmtRateCompact(perf24hSr)}%
                      </strong>
                    </span>
                  )}
                  {perf24hReqs != null && perf24hReqs > 0 && (
                    <span>24h 请求 {fmtTokenShort(perf24hReqs) || perf24hReqs.toLocaleString()}</span>
                  )}
                  {totalUsers != null && (
                    <span>用户 {fmtTokenShort(totalUsers) || totalUsers.toLocaleString()}</span>
                  )}
                  {weekTokInfo && (
                    <span
                      title={SITE_WEEK_TOKENS_TIP}
                      className={weekTokInfo.outlier ? "text-slate-400 dark:text-slate-500" : ""}
                    >
                      {weekTokInfo.outlier ? "自报周量异常（未采信）" : `站称周用 ${weekTokInfo.text} Token`}
                    </span>
                  )}
                </div>
              )}
              {(inf.registrar || inf.expiresAt) && (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  {inf.registrar && (
                    <span className="truncate max-w-full" title={inf.registrar}>
                      注册商：{inf.registrar}
                    </span>
                  )}
                  {inf.expiresAt && <span>到期：{inf.expiresAt}</span>}
                </div>
              )}
            </div>

            {/* Band B Col 2: Server Network, TLS & Status Page */}
            <div className="min-w-0 space-y-1.5 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                服务器线路与证书
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {cdnLabel && (
                  <span className="rounded bg-blue-50 px-1.5 py-0.5 font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                    {cdnLabel}
                  </span>
                )}
                {countryLabel && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                    {countryLabel}
                  </span>
                )}
                {asnLabel && (
                  <span
                    className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400"
                    title={inf.asnOrg || undefined}
                  >
                    {asnLabel}
                  </span>
                )}
                {hasHttp3 && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    HTTP/3
                  </span>
                )}
                {hasCors && (
                  <span
                    className="rounded bg-teal-50 px-1.5 py-0.5 font-medium text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                    title="允许浏览器跨域直连"
                  >
                    支持跨域直连
                  </span>
                )}
                {!cdnLabel && !countryLabel && !asnLabel && !hasHttp3 && !hasCors && !inf.tlsIssuer && (
                  <span className="text-[12px] text-slate-400">线路底细采集整理中</span>
                )}
              </div>
              {(inf.tlsIssuer || tlsDays != null) && (
                <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                  TLS：{inf.tlsIssuer || "已启用"}
                  {tlsDays != null && (
                    <span className={tlsDays <= 14 ? " font-semibold text-amber-600 dark:text-amber-400" : ""}>
                      {" · "}剩 {tlsDays} 天
                    </span>
                  )}
                </div>
              )}
              {hasAnyStatusPage && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {statusPageHref ? (
                    <a
                      href={statusPageHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
                      title={statusPage?.title || "独立公开状态监控页"}
                    >
                      <span>独立状态页</span>
                      <ArrowUpRight className="h-3 w-3 shrink-0" />
                    </a>
                  ) : (
                    <span className="font-medium text-slate-600 dark:text-slate-300">独立状态页</span>
                  )}
                  {statusPageUptime24h != null && (
                    <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                      24h {fmtRateCompact(statusPageUptime24h)}%
                    </span>
                  )}
                  {statusPageMonitors != null && statusPageMonitors > 0 && (
                    <span className="text-slate-500 dark:text-slate-400">{statusPageMonitors} 节点</span>
                  )}
                  {!statusPageHref && !hasUnlockedDomain && (
                    <button
                      type="button"
                      disabled={revealing}
                      onClick={() => void handleUnlockDomain()}
                      className="text-blue-600 hover:underline disabled:opacity-50 dark:text-blue-400"
                    >
                      解锁查看
                    </button>
                  )}
                </div>
              )}
              {rawMirrors.length > 0 && (
                <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                  {hasUnlockedDomain && unlockedMirrors.length > 0
                    ? `备用镜像：${unlockedMirrors.slice(0, 3).join(", ")}`
                    : `备用镜像：共 ${rawMirrors.length} 个（解锁后查看）`}
                </div>
              )}
            </div>

            {/* Band B Col 3: Model Ecosystem & Native Protocols */}
            <div className="min-w-0 space-y-1.5 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                模型生态与原生协议
              </div>
              <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[12px] leading-snug">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  公开 {station.modelCount} 款
                </span>
                {verifiedCount > 0 && (
                  <span
                    title={coverageTitle}
                    className={`text-[11px] font-medium ${
                      coverageLow
                        ? "text-amber-700 dark:text-amber-300"
                        : "text-emerald-700 dark:text-emerald-300"
                    }`}
                  >
                    （实测可调 {verifiedCount} 款）
                  </span>
                )}
                {loginGroupsCount > 0 && (
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    · 登录可选 {loginGroupsCount} 组
                  </span>
                )}
              </div>
              {overviewModalityParts.length > 0 && (
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {overviewModalityParts.join(" · ")}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1">
                {hasAnthropicProto && (
                  <span className="inline-flex items-center rounded border border-indigo-200/85 bg-indigo-50/80 px-1.5 py-px font-mono text-[10.5px] font-medium text-indigo-700 dark:border-indigo-800/75 dark:bg-indigo-950/55 dark:text-indigo-300">
                    Anthropic
                  </span>
                )}
                {hasResponsesProto && (
                  <span className="inline-flex items-center rounded border border-violet-200/85 bg-violet-50/80 px-1.5 py-px font-mono text-[10.5px] font-medium text-violet-700 dark:border-violet-800/75 dark:bg-violet-950/55 dark:text-violet-300">
                    Responses
                  </span>
                )}
                {hasGeminiProto && (
                  <span className="inline-flex items-center rounded border border-sky-200/85 bg-sky-50/80 px-1.5 py-px text-[10.5px] font-medium text-sky-700 dark:border-sky-800/75 dark:bg-sky-950/55 dark:text-sky-300">
                    Gemini
                  </span>
                )}
                {cap.cacheReadCov != null && cap.cacheReadCov > 0 && (
                  <span className="inline-flex items-center rounded border border-emerald-200/85 bg-emerald-50/80 px-1.5 py-px text-[10.5px] font-medium text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/55 dark:text-emerald-300">
                    缓存读 {cap.cacheReadCov}%
                  </span>
                )}
                {cap.cacheWriteCov != null && cap.cacheWriteCov > 0 && (
                  <span className="inline-flex items-center rounded border border-blue-200/85 bg-blue-50/80 px-1.5 py-px text-[10.5px] font-medium text-blue-700 dark:border-blue-800/75 dark:bg-blue-950/55 dark:text-blue-300">
                    缓存写 {cap.cacheWriteCov}%
                  </span>
                )}
                {(cap.webPlayground || station.dossier?.webPlayground || station.hasWebChat) && (
                  <span className="inline-flex items-center rounded border border-slate-200/85 bg-slate-50/80 px-1.5 py-px text-[10.5px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
                    网页试测
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Layered Verification Summary (flat hairline band, ZERO nested cards, plain human Chinese) */}
          {verificationLayers && (() => {
            const vl = verificationLayers;
            const depthBadge = resolvePublicDepthBadge(vl);
            const vetoList = (vl.vetoReasons ?? []).map((x) => x.trim()).filter(Boolean);
            const hasVeto = vetoList.length > 0 || vl.deliveryVerdict === "veto_rejected";
            const blindspotList = (vl.blindspots ?? []).map((x) => x.trim()).filter(Boolean);
            const m = vl.metrics;
            const metricItems: Array<{ key: string; label: string; cls: string }> = [];

            const emeraldTag =
              "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/55 dark:text-emerald-300";
            const amberTag =
              "border-amber-200/90 bg-amber-50/85 text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300";
            const roseTag =
              "border-rose-200/85 bg-rose-50/85 text-rose-700 dark:border-rose-800/75 dark:bg-rose-950/55 dark:text-rose-300";
            const slateTag =
              "border-slate-200/85 bg-slate-50/80 text-slate-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200";

            if (m?.antiDowngradeStatus === "pass") {
              metricItems.push({
                key: "anti-downgrade",
                label: m.antiDowngradeModel ? `${m.antiDowngradeModel} 防降智通过` : "GPT 防降智通过",
                cls: emeraldTag,
              });
            } else if (m?.antiDowngradeStatus === "fail") {
              metricItems.push({
                key: "anti-downgrade",
                label: `实测疑似降智${m.antiDowngradeReason ? `（${m.antiDowngradeReason}）` : ""}`,
                cls: roseTag,
              });
            } else if (m?.antiDowngradeStatus === "suspect") {
              metricItems.push({
                key: "anti-downgrade",
                label: `防降智存疑${m.antiDowngradeReason ? `（${m.antiDowngradeReason}）` : ""}`,
                cls: amberTag,
              });
            }

            const perfParts: string[] = [];
            if (m?.maxConcurrencyPassed != null && m.maxConcurrencyPassed > 0) {
              perfParts.push(`${m.maxConcurrencyPassed} 并发`);
            }
            if (m?.measuredAggTps != null && m.measuredAggTps > 0) {
              perfParts.push(`${Number(m.measuredAggTps.toFixed(1))} TPS`);
            } else if (m?.measuredTpm != null && m.measuredTpm > 0) {
              perfParts.push(fmtPublicTpm(m.measuredTpm));
            }
            if (perfParts.length > 0) {
              metricItems.push({
                key: "stress-perf",
                label: `实测 ${perfParts.join(" · ")}`,
                cls: emeraldTag,
              });
            }

            if (m?.rateLimit429At != null && m.rateLimit429At > 0) {
              metricItems.push({
                key: "rate-limit",
                label: `${m.rateLimit429At} 路触发限流`,
                cls: m.rateLimit429At <= 5 ? roseTag : amberTag,
              });
            }

            if (m?.billingRatio != null && m.billingRatio > 0) {
              const ratioText = m.billingRatio.toFixed(2);
              metricItems.push({
                key: "billing",
                label: m.billingStatus === "fail" ? `实扣倍率异常 ${ratioText}×` : `实扣 ${ratioText}×`,
                cls: m.billingStatus === "fail" ? roseTag : emeraldTag,
              });
            } else if (m?.billingStatus === "pass") {
              metricItems.push({ key: "billing", label: "账单实扣一致", cls: emeraldTag });
            } else if (m?.billingStatus === "fail") {
              metricItems.push({ key: "billing", label: "账单扣费异常", cls: roseTag });
            }

            if (m?.effectiveTopupRate != null && m.effectiveTopupRate > 0) {
              metricItems.push({
                key: "effective-topup",
                label: `实充汇率 ¥${Number(m.effectiveTopupRate.toFixed(2))}=$1`,
                cls: emeraldTag,
              });
            }

            if (m?.context32kOk === true) {
              metricItems.push({ key: "ctx32k", label: "32K 长上下文通过", cls: emeraldTag });
            } else if (m?.context32kOk === false) {
              metricItems.push({ key: "ctx32k", label: "32K 长上下文未通过", cls: amberTag });
            }

            if (m?.cacheHitVerified === true) {
              metricItems.push({ key: "cache", label: "缓存命中实测通过", cls: emeraldTag });
            } else if (m?.cacheHitVerified === false) {
              metricItems.push({ key: "cache", label: "缓存实测未命中", cls: amberTag });
            }

            if (m?.peakRate != null && m.peakRate > 0) {
              metricItems.push({
                key: "peak-rate",
                label: `晚 20-24 点 ${fmtRateCompact(m.peakRate)}%`,
                cls: m.peakRate >= 98 ? emeraldTag : m.peakRate < 90 ? amberTag : slateTag,
              });
            }

            if (m?.uptime30d != null && m.uptime30d > 0) {
              metricItems.push({
                key: "uptime30d",
                label: `30 天在线 ${fmtRateCompact(m.uptime30d)}%`,
                cls: m.uptime30d >= 98 ? emeraldTag : m.uptime30d < 95 ? amberTag : slateTag,
              });
            }

            const stepItems = [
              { key: "t0", title: "1. 公开基线", data: vl.layers?.t0 },
              { key: "t1", title: "2. 后台核验", data: vl.layers?.t1 },
              { key: "t2", title: "3. 实压防降智", data: vl.layers?.t2 },
              { key: "t3", title: "4. 实充深测", data: vl.layers?.t3 },
            ] as const;

            return (
              <div className="bg-white dark:bg-slate-900 tnum">
                {/* Header line */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 sm:px-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12.5px] font-bold text-slate-900 dark:text-white">
                      分层验真结论
                    </span>
                    <span
                      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${depthBadge.cls}`}
                    >
                      {depthBadge.label}
                    </span>
                    {hasVeto && (
                      <span className="inline-flex items-center rounded-md border border-rose-200/90 bg-rose-50/90 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:border-rose-800/75 dark:bg-rose-950/60 dark:text-rose-300">
                        已触发风险预警
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-slate-500 dark:text-slate-400">
                    {vl.deliveryScore > 0 && vl.deliveryMaxScore > 0 && (
                      <span>
                        实测通过 <strong className="font-mono font-semibold text-slate-800 dark:text-slate-100">{vl.deliveryScore}/{vl.deliveryMaxScore}</strong> 项
                      </span>
                    )}
                    {vl.clusterSize >= 2 && (
                      <span>同主体 {vl.clusterSize} 站</span>
                    )}
                  </div>
                </div>

                {/* 4-step horizontal layer progress track (hairline dividers, NOT cards) */}
                <div className="grid grid-cols-2 gap-px border-y border-slate-200/80 bg-slate-200/80 sm:grid-cols-4 dark:border-slate-800 dark:bg-slate-800">
                  {stepItems.map((step) => {
                    const done = Boolean(step.data?.done);
                    const summary = (step.data?.summary || "").trim() || (done ? "已核验" : "暂未实测");
                    return (
                      <div
                        key={step.key}
                        className="min-w-0 bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900"
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            aria-hidden="true"
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              done
                                ? "bg-emerald-500"
                                : "border border-slate-300 bg-transparent dark:border-slate-600"
                            }`}
                          />
                          <span
                            className={`text-[11.5px] font-semibold ${
                              done
                                ? "text-slate-900 dark:text-slate-100"
                                : "text-slate-400 dark:text-slate-500"
                            }`}
                          >
                            {step.title}
                          </span>
                        </div>
                        <p
                          className={`mt-1 line-clamp-2 text-[11.5px] leading-snug ${
                            done
                              ? "text-slate-600 dark:text-slate-300"
                              : "text-slate-400 dark:text-slate-500"
                          }`}
                          title={summary}
                        >
                          {summary}
                        </p>
                      </div>
                    );
                  })}
                </div>

                {/* Verdict headline + verified hard metrics + transparent boundary line */}
                <div className="space-y-2 px-3.5 py-3 sm:px-4">
                  {vl.headline && (
                    <p
                      className={`text-[14px] font-semibold leading-snug ${
                        hasVeto
                          ? "text-rose-700 dark:text-rose-300"
                          : "text-slate-900 dark:text-white"
                      }`}
                    >
                      {vl.headline}
                    </p>
                  )}

                  {vetoList.length > 0 && (
                    <p className="text-[11.5px] font-medium leading-relaxed text-rose-700 dark:text-rose-300">
                      风险项：{vetoList.join(" · ")}
                    </p>
                  )}

                  {metricItems.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {metricItems.map((item) => (
                        <span
                          key={item.key}
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11.5px] font-medium ${item.cls}`}
                        >
                          {item.label}
                        </span>
                      ))}
                    </div>
                  )}

                  {blindspotList.length > 0 && (
                    <p className="text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                      <span className="font-medium text-amber-700 dark:text-amber-300">未测边界：</span>
                      {blindspotList.join(" · ")}
                    </p>
                  )}

                  {!vl.layers?.t2?.done && !vl.layers?.t3?.done && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11.5px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <span>暂未收录实压或实充深测记录</span>
                      <Link
                        href="/submit?kind=供Key实测认证"
                        className="inline-flex shrink-0 items-center rounded-md border border-slate-200/90 bg-white px-2.5 py-0.5 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-600 dark:hover:text-blue-300"
                      >
                        我是站长 · 申请免费送测（仅登记意向）
                      </Link>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Band C: 7-Dim Score Breakdown + Hidden Cost Quick Summary */}
          <div className="space-y-2 bg-slate-50/40 px-3.5 py-2.5 sm:px-4 dark:bg-slate-950/25 tnum">
            {station.dims.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11.5px]">
                <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                  <span>七维评分</span>
                  <SevenDimSparkBars compact dims={station.dims.map((d) => d.score)} />
                </span>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-slate-600 dark:text-slate-300">
                  {station.dims.map((d) => (
                    <span key={d.key} title={d.note || undefined} className="whitespace-nowrap">
                      <span className="text-slate-500 dark:text-slate-400">{d.label}</span>{" "}
                      <strong className="font-mono font-semibold text-slate-900 dark:text-white">
                        {Math.round(d.score)}
                      </strong>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/60 pt-2 text-[11.5px] text-slate-600 dark:border-slate-800 dark:text-slate-300">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  <span className="text-slate-400">停服风险：</span>
                  <strong className="font-semibold text-slate-800 dark:text-slate-100">
                    {hiddenCosts.retryLabel}
                  </strong>
                </span>
                <span>
                  <span className="text-slate-400">首字体验：</span>
                  <strong className="font-semibold text-slate-800 dark:text-slate-100">
                    {hiddenCosts.ttftLabel}
                  </strong>
                </span>
                <span title={hiddenCosts.billingLabel}>
                  <span className="text-slate-400">计费透明度：</span>
                  <strong className="font-semibold text-slate-800 dark:text-slate-100">
                    {hiddenCosts.billingStars}/5
                  </strong>
                </span>
                <span title={hiddenCosts.missingCompliance.join(" · ") || undefined}>
                  <span className="text-slate-400">企业采购：</span>
                  <strong className="font-semibold text-slate-800 dark:text-slate-100">
                    {enterpriseSupportText}
                  </strong>
                </span>
              </div>
              <Link
                href="/governance"
                className="shrink-0 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                评分与透明治理规则 →
              </Link>
            </div>
          </div>

          {/* Band D: Single Announcement + Policy Redlines & Perks (only when present) */}
          {hasNoticeOrPolicyBand && (
            <div id="sec-dossier-notice" className="space-y-2.5 px-3.5 py-3 sm:px-4">
              {(intelNotice || intelNoticeLocked) && (
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                      站方公告与活动
                    </span>
                    {intelNotice && intelNotice.length > 140 && (
                      <button
                        type="button"
                        onClick={() => setNoticeExpanded((v) => !v)}
                        aria-expanded={noticeExpanded}
                        className="inline-flex shrink-0 items-center gap-0.5 text-[11.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                      >
                        <span>{noticeExpanded ? "收起" : "展开完整公告"}</span>
                        {noticeExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                  {intelNotice ? (
                    <p
                      className={`mt-1 whitespace-pre-line break-words text-[12px] leading-relaxed text-slate-600 dark:text-slate-300 ${
                        intelNotice.length > 140 && !noticeExpanded ? "line-clamp-3" : ""
                      }`}
                    >
                      {intelNotice}
                    </p>
                  ) : (
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-slate-500 dark:text-slate-400">
                      <span>已收录完整站方公告，解锁站点后可查看全文</span>
                      <button
                        type="button"
                        disabled={revealing}
                        onClick={() => void handleUnlockDomain()}
                        className="font-semibold text-blue-600 hover:underline disabled:opacity-50 dark:text-blue-400"
                      >
                        {revealing ? "解锁中…" : "解锁查看"}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {hasPolicyRow && (
                <div
                  className={`space-y-1.5 ${
                    intelNotice || intelNoticeLocked
                      ? "border-t border-slate-100 pt-2.5 dark:border-slate-800"
                      : ""
                  }`}
                >
                  <div className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                    封号红线与政策边界
                  </div>
                  {(policyRedlineItems.length > 0 || policyPerkItems.length > 0 || extraPolicyTags.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {policyRedlineItems.map((item) => (
                        <span
                          key={item.key}
                          className="inline-flex items-center rounded-md border border-amber-200/90 bg-amber-50/85 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300"
                        >
                          {item.label}
                        </span>
                      ))}
                      {policyPerkItems.map((item) => (
                        <span
                          key={item.key}
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                            item.tone === "emerald"
                              ? "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300"
                              : "border-blue-200/85 bg-blue-50/80 text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/50 dark:text-blue-300"
                          }`}
                        >
                          {item.label}
                        </span>
                      ))}
                      {extraPolicyTags.map((t) => (
                        <span
                          key={t}
                          className="inline-flex items-center rounded-md border border-slate-200/85 bg-slate-50/80 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                  {policyExcerpt && (
                    <p className="border-l-2 border-slate-200 pl-2.5 text-[11.5px] leading-relaxed text-slate-500 break-words dark:border-slate-700 dark:text-slate-400">
                      “{policyExcerpt}”
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Verified Self-Operated Commitment Flat Hairline Band (only when self-operated) */}
      {isSelfOperated && selfProfile && (
        <section
          aria-label="平台自营履约承诺"
          className="min-w-0 overflow-hidden rounded-xl border border-blue-200/85 bg-white dark:border-blue-900/60 dark:bg-slate-900"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-100/90 bg-blue-50/45 px-3.5 py-2.5 sm:px-4 dark:border-blue-900/50 dark:bg-blue-950/30">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white">
                <FileCheck2 className="h-3 w-3" />
                平台自营 · 履约承诺
              </span>
              <span className="text-[13px] font-bold text-slate-900 dark:text-white">{selfProfile.brand}</span>
              <span className="text-xs text-slate-500 dark:text-slate-400">{selfProfile.tagline}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={buildSelfOpUrl(`https://${selfProfile.canonicalDomain}/`, "site_detail_fulfillment", {
                  content: selfProfile.canonicalDomain,
                })}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <span>直达官网</span>
                <ExternalLink className="h-3 w-3 shrink-0" />
              </a>
              <button
                type="button"
                onClick={() => appStore.openInquiryModal("enterprise", `site-self:${effectiveDomain}`)}
                className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300 dark:hover:bg-blue-950/60"
              >
                <Building2 className="h-3 w-3 shrink-0" />
                <span>团队开票对接</span>
              </button>
            </div>
          </div>

          <div className="border-b border-blue-100/80 px-3.5 py-2 text-xs text-slate-600 sm:px-4 dark:border-blue-900/50 dark:text-slate-300">
            {selfProfile.pricingModelSummary}
          </div>

          <div className="grid grid-cols-1 gap-px bg-blue-100/75 sm:grid-cols-2 dark:bg-blue-900/40">
            {selfProfile.verifiedCommitments.map((item) => (
              <div key={item.title} className="bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                    {item.title}
                  </span>
                  {item.evidenceLink && (
                    <Link
                      href={item.evidenceLink}
                      className="shrink-0 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                    >
                      核验依据 →
                    </Link>
                  )}
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                  {item.detail}
                </p>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-4 border-t border-blue-100/80 bg-slate-50/40 px-3.5 py-2 text-[11.5px] sm:px-4 dark:border-blue-900/50 dark:bg-slate-950/30">
            <Link href="/governance" className="font-semibold text-blue-700 hover:underline dark:text-blue-300">
              算法透明与零加权声明 →
            </Link>
            <Link href="/business" className="font-semibold text-blue-700 hover:underline dark:text-blue-300">
              企业采购：统一账单与开票说明 →
            </Link>
          </div>
        </section>
      )}

      {/* ===================================================================== */}
      {/* SECTION 2: 全站分组与模型报价 (Full table immediately, ZERO duplicate cards) */}
      {/* ===================================================================== */}
      <section
        id="sec-quotes"
        aria-label="全站分组与模型报价"
        className="scroll-mt-[112px] min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <V3SectionHeader
          title="全站分组与模型报价"
          count={quotesQ.data?.pagination.total || station.modelCount}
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
                  {coverageLow ? ` / 公开 ${station.modelCount}` : ""} 款
                </span>
              )}
              <button
                type="button"
                disabled={liveChecking}
                onClick={() => void handleLivePriceCheck()}
                className="inline-flex min-h-[28px] items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/80 px-2.5 py-1 text-[11.5px] font-semibold text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-60 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/60"
              >
                <RefreshCw className={`h-3 w-3 ${liveChecking ? "animate-spin" : ""}`} />
                <span>{liveChecking ? "直连核对中…" : "实时核对官网最新价"}</span>
              </button>
            </div>
          }
        />

        {/* Compact Wrapping Group Matrix (max 8 visible + expand toggle) */}
        {station.groups.length > 0 && (
          <div className="space-y-1.5 border-b border-slate-100 px-3.5 py-2.5 sm:px-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] tnum">
              <button
                type="button"
                onClick={() => {
                  setSelectedGroupName(null);
                  setQPage(1);
                  setExpandedQuoteKey(null);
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
                      setSelectedGroupName(active ? null : g.name);
                      setQPage(1);
                      setExpandedQuoteKey(null);
                    }}
                    className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 font-medium transition-colors ${
                      active
                        ? "border-blue-600 bg-blue-600 text-white"
                        : "border-slate-200/90 bg-slate-50/75 text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/75 dark:text-slate-200"
                    }`}
                  >
                    <span className="truncate max-w-[160px]">{g.name}</span>
                    <span className={`font-mono text-[10.5px] ${active ? "text-blue-100" : "text-slate-400"}`}>
                      ×{g.ratio}
                    </span>
                  </button>
                );
              })}
              {station.groups.length > 8 && (
                <button
                  type="button"
                  onClick={() => setGroupsExpanded((v) => !v)}
                  className="inline-flex items-center gap-0.5 rounded-md px-2 py-0.5 text-[11px] font-semibold text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/50"
                >
                  <span>{showAllGroups ? "收起分组" : `展开全部 ${station.groups.length} 个分组`}</span>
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

        {/* Single Crisp Filter Line: Search + Lane + Channel Chips + Page Info */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/45 px-3.5 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-950/35">
          <div className="flex flex-1 flex-wrap items-center gap-2 min-w-0">
            <div className="relative w-full sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={qSearch}
                onChange={(e) => {
                  setQSearch(e.target.value);
                  setQPage(1);
                }}
                placeholder="搜模型名，如 claude / gpt / deepseek"
                className="min-h-[32px] w-full rounded-lg border border-slate-200 bg-white py-1 pl-8 pr-7 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
              {qSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setQSearch("");
                    setQPage(1);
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
                  setQSearch(qSearch.toLowerCase() === urlModelParam.toLowerCase() ? "" : urlModelParam);
                  setQPage(1);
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
                setQLane(e.target.value);
                setQPage(1);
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
                      onClick={() => toggleQuoteChannel(tagId)}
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
                    onClick={() => {
                      setQuoteChannels([]);
                      setQPage(1);
                    }}
                    className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                  >
                    <X className="h-3 w-3" /> 清空
                  </button>
                )}
              </div>
            )}
          </div>

          {quotesQ.data && (
            <span className="shrink-0 text-[11.5px] text-slate-500 tnum dark:text-slate-400">
              共 {quotesQ.data.pagination.total} 条 · 第 {quotesQ.data.pagination.page}/{quotesQ.data.pagination.totalPages} 页
            </span>
          )}
        </div>

        {/* Concise Amber Banner (flat hairline strip, only when caveat/stale applies) */}
        {(bil.modelPlazaQuotaDisplay ||
          (station.topupNote && /配额|未改|发卡|套餐/.test(station.topupNote)) ||
          isStaleSnapshot) && (
          <div className="flex items-start gap-2 border-b border-amber-200/75 bg-amber-50/70 px-3.5 py-2 text-[11.5px] text-amber-900 sm:px-4 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="space-y-0.5 leading-snug">
              {bil.modelPlazaQuotaDisplay && (
                <div className="font-semibold">原站使用站内余额计价，下表已换算为人民币。</div>
              )}
              {station.topupNote && /配额|未改|发卡|套餐/.test(station.topupNote) && (
                <div>计价口径：{station.topupNote}</div>
              )}
              {isStaleSnapshot && (
                <div>当前快照已超 48 小时，可点击右上角「实时核对官网最新价」直连复核。</div>
              )}
            </div>
          </div>
        )}

        {/* Live Price Check Error / Result (flat hairline strip) */}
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
                  return (
                    <div
                      key={`${s.model}-${s.group}`}
                      className="min-w-0 bg-white/95 px-3 py-2 text-[11px] text-slate-700 dark:bg-slate-900/95 dark:text-slate-200"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCopyModelId(liveCopyKey, s.model)}
                          title={`点击一键复制原站实时调用名：${s.model}`}
                          className="inline-flex min-w-0 items-center gap-1 truncate font-mono font-semibold hover:text-blue-600 dark:hover:text-blue-400"
                        >
                          <span className="truncate">{s.model}</span>
                          {copiedIdx === liveCopyKey ? (
                            <Check className="h-3 w-3 shrink-0 text-emerald-600" />
                          ) : (
                            <Copy className="h-2.5 w-2.5 shrink-0 opacity-65" />
                          )}
                        </button>
                        <Link
                          href={buildSiteSetupHref(s.model, s.model)}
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

        {/* Mobile Flat Hairline Model List (< md, ZERO nested cards) */}
        <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800 tnum">
          {quotesQ.isLoading && (
            <div className="py-10 text-center text-xs text-slate-400">正在加载价目表…</div>
          )}
          {quotesQ.data?.rows.map((r) => {
            const rowRawModel = r.raw_model_name || r.rawModelName || null;
            const copyModelId = rowRawModel || r.canonical;
            const isAliasDiff =
              Boolean(rowRawModel) && rowRawModel!.toLowerCase() !== r.canonical.toLowerCase();
            const isNonDefaultGroup =
              r.group_name.trim() !== "" && r.group_name.trim().toLowerCase() !== "default";
            const rowCopyKey = `q:${r.model_slug}:${r.lane}:${r.group_name}`;
            const rowProtos = (r.protocols || []).map(normalizeSiteProtocolChip);
            const isRowExpanded = expandedQuoteKey === rowCopyKey;
            return (
              <div key={`m-${r.model_slug}-${r.lane}-${r.group_name}`} className="min-w-0 space-y-2 px-3.5 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <Link
                      href={`/model/${encodeURIComponent(r.model_slug)}`}
                      className="block font-mono text-[13px] font-bold leading-snug text-slate-900 hover:text-blue-600 break-all dark:text-slate-100 dark:hover:text-blue-400"
                    >
                      {r.canonical}
                    </Link>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1">
                      {renderModelKeyBadge(r.model_slug, r.canonical, r.group_name)}
                      {renderModelPerfBadge(r.model_slug, r.canonical)}
                      {isAliasDiff && (
                        <span className="inline-flex max-w-full items-center rounded border border-amber-300/90 bg-amber-50/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-800 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-300">
                          <span className="truncate">改名/前缀: {copyModelId}</span>
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="font-mono text-[13.5px] font-extrabold whitespace-nowrap text-slate-900 dark:text-white">
                      {r.kind === "call"
                        ? `${fmtMoney(r.call_cny)}/次`
                        : r.input_cny != null
                          ? `${fmtMoney(r.input_cny)}/M起`
                          : "—"}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {r.kind === "call" ? "按次计费" : "输入单价"}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[11px] font-medium break-all ${
                      r.lane === "caveat"
                        ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                        : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {r.group_name}
                  </span>
                  {isNonDefaultGroup && (
                    <span className="rounded bg-amber-50 px-1 py-0.5 text-[9.5px] font-semibold text-amber-800 ring-1 ring-amber-300/80 dark:bg-amber-950/60 dark:text-amber-300">
                      非默认组
                    </span>
                  )}
                  <ChannelTagBadges
                    tags={r.channelTags}
                    max={2}
                    compact
                    activeTags={quoteChannels}
                    onTagClick={toggleQuoteChannel}
                  />
                  {rowProtos.map((proto) => (
                    <span
                      key={proto.key}
                      className={`inline-flex items-center rounded px-1 py-0.5 text-[9.5px] font-semibold leading-tight ${proto.cls}`}
                    >
                      {proto.label}
                    </span>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-600 dark:text-slate-300">
                  <span>
                    <span className="text-slate-400">输入/输出：</span>
                    <strong className="font-mono font-semibold text-slate-800 dark:text-slate-100">
                      {r.kind === "token" ? `${fmtMoney(r.input_cny)} / ${fmtMoney(r.output_cny)}` : "按次计费"}
                    </strong>
                  </span>
                  <span>
                    <span className="text-slate-400">缓存读：</span>
                    <strong className="font-mono font-semibold">
                      {r.cache_cny != null ? fmtMoney(r.cache_cny) : "—"}
                    </strong>
                  </span>
                </div>

                <div className="flex items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyModelId(rowCopyKey, copyModelId)}
                    className={`inline-flex min-h-[32px] flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors ${
                      copiedIdx === rowCopyKey
                        ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                        : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    }`}
                  >
                    {copiedIdx === rowCopyKey ? (
                      <>
                        <Check className="h-3 w-3 shrink-0" /> 已复制 ID
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3 shrink-0 opacity-75" /> 复制 ID
                      </>
                    )}
                  </button>
                  <Link
                    href={buildSiteSetupHref(r.model_slug, copyModelId, r.group_name)}
                    className="inline-flex min-h-[32px] flex-1 items-center justify-center gap-1 rounded-lg border border-emerald-200/90 bg-emerald-50/80 px-2 py-1 text-[11px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/55 dark:text-emerald-300"
                  >
                    <Wrench className="h-3 w-3 shrink-0" /> 配端
                  </Link>
                  <Link
                    href={buildSitePlaygroundHref(r.model_slug, copyModelId, r.group_name)}
                    className="inline-flex min-h-[32px] items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    <FlaskConical className="h-3 w-3 shrink-0" /> 实测
                  </Link>
                  <button
                    type="button"
                    onClick={() => setExpandedQuoteKey((prev) => (prev === rowCopyKey ? null : rowCopyKey))}
                    aria-expanded={isRowExpanded}
                    className="inline-flex min-h-[32px] items-center justify-center gap-0.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                  >
                    {isRowExpanded ? (
                      <>
                        收起 <ChevronUp className="h-3 w-3" />
                      </>
                    ) : (
                      <>
                        详情 <ChevronDown className="h-3 w-3" />
                      </>
                    )}
                  </button>
                </div>
                {isRowExpanded && (
                  <div className="-mx-3.5 mt-2 border-t border-slate-200/80 dark:border-slate-800">
                    {renderQuoteExpandedPanel(r, rowProtos, copyModelId, isAliasDiff)}
                  </div>
                )}
              </div>
            );
          })}
          {!quotesQ.isLoading && quotesQ.data && quotesQ.data.rows.length === 0 && (
            <div className="py-10 text-center text-xs text-slate-400">
              <V3EmptyState title="当前筛选条件下暂无匹配模型报价" />
              {quoteChannels.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setQuoteChannels([]);
                    setQPage(1);
                  }}
                  className="mt-2 inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                >
                  清空渠道来源筛选
                </button>
              )}
            </div>
          )}
        </div>

        {/* Desktop Model Quotes Table (>= md) */}
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-xs tnum">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/40 text-slate-500 dark:border-slate-800 dark:bg-slate-950/25">
                <th className="py-2 pl-4 pr-3 font-medium">模型名称 / 调用名</th>
                <th className="px-3 py-2 font-medium">分组</th>
                <th className="px-3 py-2 text-right font-medium">计费方式 / 按次</th>
                <th className="px-3 py-2 text-right font-medium">按量单价（输入 / 输出·每百万）</th>
                <th className="px-3 py-2 text-right font-medium">缓存读</th>
                <th className="py-2 pl-3 pr-4 text-right font-medium whitespace-nowrap">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {quotesQ.isLoading && (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-400">
                    正在加载价目表…
                  </td>
                </tr>
              )}
              {quotesQ.data?.rows.map((r) => {
                const rowRawModel = r.raw_model_name || r.rawModelName || null;
                const copyModelId = rowRawModel || r.canonical;
                const isAliasDiff =
                  Boolean(rowRawModel) && rowRawModel!.toLowerCase() !== r.canonical.toLowerCase();
                const isNonDefaultGroup =
                  r.group_name.trim() !== "" && r.group_name.trim().toLowerCase() !== "default";
                const rowCopyKey = `q:${r.model_slug}:${r.lane}:${r.group_name}`;
                const rowProtos = (r.protocols || []).map(normalizeSiteProtocolChip);
                const isRowExpanded = expandedQuoteKey === rowCopyKey;
                return (
                  <Fragment key={`${r.model_slug}-${r.lane}-${r.group_name}`}>
                    <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
                      <td className="py-2.5 pl-4 pr-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={`/model/${encodeURIComponent(r.model_slug)}`}
                            className="font-mono font-semibold text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                          >
                            {r.canonical}
                          </Link>
                          {renderModelKeyBadge(r.model_slug, r.canonical, r.group_name)}
                          {renderModelPerfBadge(r.model_slug, r.canonical)}
                          <button
                            type="button"
                            onClick={() => void handleCopyModelId(rowCopyKey, copyModelId)}
                            title={
                              isAliasDiff
                                ? `该站修改了调用名/前缀：${copyModelId}（点击一键复制）`
                                : `点击一键复制调用名：${copyModelId}`
                            }
                            className={`inline-flex items-center gap-1 rounded border px-1.5 py-[1px] font-mono text-[10px] leading-tight transition-colors ${
                              copiedIdx === rowCopyKey
                                ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : isAliasDiff
                                  ? "border-amber-300/90 bg-amber-50/90 font-semibold text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                                  : "border-slate-200 bg-slate-50 text-slate-500 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300"
                            }`}
                          >
                            <span className="max-w-[180px] truncate">
                              {copiedIdx === rowCopyKey
                                ? "已复制"
                                : isAliasDiff
                                  ? `改名/前缀: ${copyModelId}`
                                  : `调用名: ${copyModelId}`}
                            </span>
                            {copiedIdx === rowCopyKey ? (
                              <Check className="h-2.5 w-2.5 shrink-0" />
                            ) : (
                              <Copy className="h-2.5 w-2.5 shrink-0 opacity-75" />
                            )}
                          </button>
                        </div>
                        {rowProtos.length > 0 && (
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {rowProtos.map((proto) => (
                              <span
                                key={proto.key}
                                className={`inline-flex items-center rounded px-1 py-[1px] text-[9.5px] font-semibold leading-tight ${proto.cls}`}
                                title={proto.tip}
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
                            className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                              r.lane === "caveat"
                                ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                                : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                            }`}
                          >
                            {r.group_name}
                          </span>
                          {isNonDefaultGroup && (
                            <span
                              className="rounded bg-amber-50 px-1 py-[1px] text-[9.5px] font-semibold text-amber-800 ring-1 ring-amber-300/80 dark:bg-amber-950/60 dark:text-amber-300"
                              title={`该模型位于 ${r.group_name} 分组（非 default），创建令牌时需手动绑定该分组`}
                            >
                              非默认组
                            </span>
                          )}
                          <ChannelTagBadges
                            tags={r.channelTags}
                            max={2}
                            compact
                            activeTags={quoteChannels}
                            onTagClick={toggleQuoteChannel}
                          />
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold whitespace-nowrap text-slate-900 dark:text-white">
                        {r.kind === "call"
                          ? `${fmtMoney(r.call_cny)}/次`
                          : "按量"}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono whitespace-nowrap text-slate-600 dark:text-slate-300">
                        {r.kind === "token" ? `${fmtMoney(r.input_cny)} / ${fmtMoney(r.output_cny)}` : "按次计费"}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono whitespace-nowrap text-slate-500">
                        {r.cache_cny != null ? fmtMoney(r.cache_cny) : "—"}
                      </td>
                      <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1">
                          <Link
                            href={buildSiteSetupHref(r.model_slug, copyModelId, r.group_name)}
                            className="inline-flex items-center gap-0.5 rounded-md border border-emerald-200/90 bg-emerald-50/75 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/55 dark:text-emerald-300"
                            title={`带入 ${station.name} + ${copyModelId}，10 秒复制客户端配置`}
                          >
                            <Wrench className="h-2.5 w-2.5" /> 配端
                          </Link>
                          <Link
                            href={buildSitePlaygroundHref(r.model_slug, copyModelId, r.group_name)}
                            className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                            title={`带入 ${station.name} (${r.group_name}) 到实测沙盒`}
                          >
                            <FlaskConical className="h-2.5 w-2.5" /> 实测
                          </Link>
                          <button
                            type="button"
                            onClick={() => setExpandedQuoteKey((prev) => (prev === rowCopyKey ? null : rowCopyKey))}
                            aria-expanded={isRowExpanded}
                            className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                            title="展开该模型分组倍率、24h实况与 Key 指纹实测明细"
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
                        <td colSpan={6} className="p-0">
                          {renderQuoteExpandedPanel(r, rowProtos, copyModelId, isAliasDiff)}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {!quotesQ.isLoading && quotesQ.data && quotesQ.data.rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-400">
                    <V3EmptyState title="当前筛选条件下暂无匹配模型报价" />
                    {quoteChannels.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuoteChannels([]);
                          setQPage(1);
                        }}
                        className="mt-2 inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                      >
                        清空渠道来源筛选
                      </button>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {quotesQ.data && quotesQ.data.pagination.totalPages > 1 && (
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-3.5 py-2.5 sm:justify-end sm:px-4 dark:border-slate-800">
            <button
              type="button"
              disabled={qPage <= 1}
              onClick={() => setQPage((p) => Math.max(1, p - 1))}
              className="min-h-[34px] rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 sm:min-h-0 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              上一页
            </button>
            <span className="text-xs text-slate-500 tnum">
              {quotesQ.data.pagination.page} / {quotesQ.data.pagination.totalPages}
            </span>
            <button
              type="button"
              disabled={qPage >= quotesQ.data.pagination.totalPages}
              onClick={() => setQPage((p) => p + 1)}
              className="min-h-[34px] rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 sm:min-h-0 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              下一页
            </button>
          </div>
        )}
      </section>

      {/* ===================================================================== */}
      {/* SECTION 3: 实测稳定性、24h 模型表现与避坑证据 (Single flat container)     */}
      {/* ===================================================================== */}
      <section
        id="sec-evidence"
        aria-label="实测稳定性、24h 模型表现与避坑证据"
        className="scroll-mt-[112px] min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <V3SectionHeader
          title="实测稳定性、24h 模型表现与避坑证据"
          count={evidenceCount}
          right={
            <button
              type="button"
              onClick={openFocusedKeyTester}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200/90 bg-emerald-50/75 px-2.5 py-1 text-[11.5px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span>测我的 Key</span>
            </button>
          }
        />

        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {/* 1) Platform Truth Probes + Concise Scenario Notes */}
          {(radarCapBadges.length > 0 || topScenarioNotes.length > 0) && (
            <div className="space-y-2 px-3.5 py-3 sm:px-4">
              {radarCapBadges.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                      平台真号实测结论
                    </span>
                    {capProbeMeta && (
                      <span className="font-mono text-[11px] text-slate-400 tnum">{capProbeMeta}</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {radarCapBadges.map((item) => (
                      <span
                        key={item.key}
                        title={item.title}
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11.5px] font-medium tnum ${item.cls}`}
                      >
                        {item.isFail && <AlertTriangle className="h-3 w-3 shrink-0" />}
                        <span>{item.label}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {topScenarioNotes.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px]">
                  {topScenarioNotes.map((note) => (
                    <span
                      key={note.key}
                      className={`font-medium ${
                        note.tone === "rose"
                          ? "text-rose-700 dark:text-rose-300"
                          : note.tone === "amber"
                            ? "text-amber-800 dark:text-amber-300"
                            : note.tone === "blue"
                              ? "text-blue-700 dark:text-blue-300"
                              : "text-emerald-700 dark:text-emerald-300"
                      }`}
                    >
                      {note.text}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 2) Time-of-Day Stability 3-Col Strip + 90d Price Changes */}
          {(todSlots.length > 0 || history90dItems.length > 0) && (
            <div className="space-y-2.5 px-3.5 py-3 sm:px-4">
              {todSlots.length > 0 && (
                <div>
                  <div className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                    分时段稳定性（北京时间）
                  </div>
                  <div
                    className={`mt-2 grid divide-y divide-slate-100 dark:divide-slate-800 ${
                      todSlots.length === 1
                        ? "grid-cols-1"
                        : todSlots.length === 2
                          ? "grid-cols-1 sm:grid-cols-2 sm:divide-x sm:divide-y-0"
                          : "grid-cols-1 sm:grid-cols-3 sm:divide-x sm:divide-y-0"
                    }`}
                  >
                    {todSlots.map((slot) => (
                      <div
                        key={slot.key}
                        className="min-w-0 py-2 first:pt-0 last:pb-0 sm:px-3.5 sm:py-0 sm:first:pl-0 sm:last:pr-0"
                      >
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">{slot.label}</div>
                        <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 tnum">
                          <span className={`text-[16px] font-bold leading-tight ${slot.rateTone}`}>
                            {slot.rateText}
                          </span>
                          {slot.msText && (
                            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              中位 {slot.msText}
                            </span>
                          )}
                          {!slot.status && slot.samplesText && (
                            <span className="text-[11px] text-slate-400 dark:text-slate-500">
                              {slot.samplesText}
                            </span>
                          )}
                        </div>
                        {slot.status && (
                          <span
                            className={`mt-1 inline-flex max-w-full flex-wrap items-center rounded border px-1.5 py-0.5 text-[10.5px] font-medium leading-snug tnum ${slot.status.cls}`}
                          >
                            {slot.status.label}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {history90dItems.length > 0 && (
                <div
                  className={`flex flex-wrap items-center gap-1.5 ${
                    todSlots.length > 0 ? "border-t border-slate-100 pt-2.5 dark:border-slate-800" : ""
                  }`}
                >
                  <span className="shrink-0 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    近 90 天调价记录
                  </span>
                  {history90dItems.map((item) => (
                    <span
                      key={item.key}
                      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium tnum ${item.cls}`}
                    >
                      {item.label}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 3) NEW: 24h Per-Model Live Performance Table */}
          {perfByModel.length > 0 && (
            <div className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 sm:px-4">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                    24h 单模型实况表现
                  </span>
                  <span className="rounded bg-slate-100 px-1.5 py-px font-mono text-[10.5px] font-semibold text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                    {perfByModel.length} 款
                  </span>
                </div>
                {perfByModel.length > 10 && (
                  <button
                    type="button"
                    onClick={() => setPerfModelsExpanded((v) => !v)}
                    className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
                  >
                    <span>{perfModelsExpanded ? "收起至前 10 款" : `展开全部 ${perfByModel.length} 款`}</span>
                    {perfModelsExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>
                )}
              </div>
              <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800">
                <table className="w-full text-left text-[11.5px] tnum">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50/45 text-slate-500 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-400">
                      <th className="py-1.5 pl-4 pr-3 font-medium">模型</th>
                      <th className="px-3 py-1.5 text-right font-medium">24h 成功率</th>
                      <th className="px-3 py-1.5 text-right font-medium">首字耗时</th>
                      <th className="px-3 py-1.5 text-right font-medium">速度 t/s</th>
                      <th className="px-3 py-1.5 text-right font-medium">样本数</th>
                      <th className="py-1.5 pl-3 pr-4 text-right font-medium">近期脉冲</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {visiblePerfModels.map((m) => {
                      const srCls =
                        m.sr == null
                          ? "text-slate-400"
                          : m.sr >= 95
                            ? "font-bold text-emerald-700 dark:text-emerald-400"
                            : m.sr >= 80
                              ? "font-bold text-amber-700 dark:text-amber-300"
                              : "font-bold text-rose-600 dark:text-rose-400";
                      return (
                        <tr key={m.model} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
                          <td className="py-2 pl-4 pr-3">
                            <button
                              type="button"
                              onClick={() => {
                                setQSearch(m.model);
                                setQPage(1);
                                scrollToSection("sec-quotes");
                              }}
                              title={`点击在报价表中筛选 ${m.model}`}
                              className="max-w-[260px] truncate text-left font-mono font-semibold text-slate-800 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                            >
                              {m.model}
                            </button>
                          </td>
                          <td className={`px-3 py-2 text-right font-mono whitespace-nowrap ${srCls}`}>
                            {m.sr != null && Number.isFinite(m.sr) ? `${fmtRateCompact(m.sr)}%` : "—"}
                          </td>
                          <td className="px-3 py-2 text-right font-mono whitespace-nowrap text-slate-700 dark:text-slate-200">
                            {m.ttftSec != null && m.ttftSec > 0 ? `${m.ttftSec}s` : "—"}
                          </td>
                          <td className="px-3 py-2 text-right font-mono whitespace-nowrap text-slate-700 dark:text-slate-200">
                            {m.tps != null && m.tps > 0 ? `${Number(m.tps.toFixed(1))} t/s` : "—"}
                          </td>
                          <td className="px-3 py-2 text-right font-mono whitespace-nowrap text-slate-500 dark:text-slate-400">
                            {m.reqs != null && m.reqs > 0 ? `${m.reqs.toLocaleString()} 次` : "—"}
                          </td>
                          <td className="py-2 pl-3 pr-4 text-right whitespace-nowrap">
                            {m.recentBars && m.recentBars.length > 0 ? (
                              <span
                                className="inline-flex items-end gap-[2px] align-middle"
                                title={`最近时段成功率：${m.recentBars.slice(-12).map((v) => `${v}%`).join(" / ")}`}
                              >
                                {m.recentBars.slice(-12).map((val, bi) => (
                                  <span
                                    key={bi}
                                    className={`h-3.5 w-1.5 rounded-[1.5px] ${
                                      val >= 90 ? "bg-emerald-500" : val >= 60 ? "bg-amber-400" : "bg-rose-500"
                                    }`}
                                  />
                                ))}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 4) Multi-Source Independent Verifications (2-col hairline grid, top 6 + expand toggle) */}
          {verifList.length > 0 && (
            <div className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 sm:px-4">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                    多源独立监测与验真记录
                  </span>
                  <span className="rounded bg-slate-100 px-1.5 py-px font-mono text-[10.5px] font-semibold text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                    {verifList.length} 条
                  </span>
                </div>
                {verifList.length > 6 && (
                  <button
                    type="button"
                    onClick={() => setVerifsExpanded((v) => !v)}
                    className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
                  >
                    <span>{verifsExpanded ? "收起至前 6 条" : `展开全部 ${verifList.length} 条`}</span>
                    {verifsExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-px border-t border-slate-100 bg-slate-100 sm:grid-cols-2 dark:border-slate-800 dark:bg-slate-800 tnum">
                {visibleVerifs.map((v, idx) => {
                  const vKey = (v.verdict || "").trim().toLowerCase();
                  const vMeta = VERIF_VERDICT_ZH[vKey] ?? {
                    label: "待核实",
                    cls: "border-slate-200/85 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
                  };
                  const proofHref = safeExternalUrl(v.proofUrl);
                  return (
                    <div
                      key={`${v.sourceName}-${v.modelSlug || "site"}-${idx}`}
                      className="flex min-w-0 items-start justify-between gap-2 bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900"
                    >
                      <div className="min-w-0 space-y-1 text-[11.5px]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-slate-800 dark:text-slate-100">
                            {VERIF_SRC_LABELS[v.sourceName] || v.sourceName}
                          </span>
                          <span className={`inline-flex items-center rounded border px-1.5 py-px text-[10px] font-semibold ${vMeta.cls}`}>
                            {vMeta.label}
                          </span>
                          {v.modelSlug && v.modelSlug.toLowerCase() !== "unknown" && (
                            <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                              {v.modelSlug}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-600 dark:text-slate-300">
                          {v.uptime24h != null && (
                            <span className="font-semibold text-slate-800 dark:text-slate-100">
                              24h {fmtRateCompact(v.uptime24h)}%
                            </span>
                          )}
                          {v.ttftMs != null && v.ttftMs > 0 && <span>首字 {fmtSecZh(v.ttftMs)}</span>}
                          {v.tps != null && v.tps > 0 && <span>{Number(v.tps.toFixed(1))} t/s</span>}
                          {v.iqPassed != null && v.iqTotal != null && v.iqTotal > 0 && (
                            <span>推理 {v.iqPassed}/{v.iqTotal}</span>
                          )}
                          {v.cacheHitRate != null && v.cacheHitRate > 0 && (
                            <span>缓存 {Math.round(v.cacheHitRate * 100)}%</span>
                          )}
                          {v.verifiedAt && (
                            <span className="text-slate-400">{formatRelativeTime(v.verifiedAt)}</span>
                          )}
                        </div>
                        {v.summary && (
                          <p className="line-clamp-2 text-[11px] leading-snug text-slate-500 dark:text-slate-400" title={v.summary}>
                            {v.summary}
                          </p>
                        )}
                      </div>
                      {proofHref && (
                        <a
                          href={proofHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 whitespace-nowrap text-[11px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
                        >
                          溯源 ↗
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 5) Same-Owner Cluster (privacy-safe: NEVER leaks raw siblings before unlock) */}
          {effectiveClusterSize != null && (
            <div className="space-y-2 px-3.5 py-3 sm:px-4">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                  同主关联图谱
                </span>
                <span className="text-[12px] font-semibold text-slate-700 tnum dark:text-slate-200">
                  同源关联共 {effectiveClusterSize} 个域名
                </span>
                {effectiveClusterSignals.map((sig) => (
                  <span
                    key={sig}
                    className="inline-flex items-center rounded border border-slate-200/85 bg-slate-50/80 px-1.5 py-px text-[10.5px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300"
                  >
                    {sig}
                  </span>
                ))}
              </div>
              {!hasUnlockedDomain ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-slate-500 dark:text-slate-400">
                  <span>解锁后可查看关联域名，防同一运营方连坐</span>
                  <button
                    type="button"
                    disabled={revealing}
                    onClick={() => void handleUnlockDomain()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-200 bg-blue-50/75 px-2.5 py-1 text-[11.5px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                  >
                    <Unlock className="h-3 w-3" />
                    <span>{revealing ? "解锁中…" : "解锁查看"}</span>
                  </button>
                </div>
              ) : unlockedClusterSiblings.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {unlockedClusterSiblings.map((sib) => (
                    <Link
                      key={sib}
                      href={`/site/${encodeURIComponent(sib)}`}
                      className="inline-flex max-w-full items-center gap-1 rounded-md border border-slate-200/90 bg-slate-50/75 px-2 py-0.5 font-mono text-[11px] font-medium text-blue-700 transition-colors hover:border-blue-300 hover:bg-blue-50/60 dark:border-slate-700 dark:bg-slate-800/70 dark:text-blue-300 dark:hover:border-blue-700"
                    >
                      <span className="truncate">{sib}</span>
                      <ArrowUpRight className="h-3 w-3 shrink-0" />
                    </Link>
                  ))}
                </div>
              ) : null}
            </div>
          )}

          {/* 6) Compact Station Channel Monitors (only when channel/spot/procurement observations exist) */}
          {hasChannelMonitors && (
            <div className="px-3.5 py-3 sm:px-4">
              <SiteLoginStabilityBanner
                data={observations}
                verifications={verifList}
                defaultExpanded={false}
                onOpenKeyTester={openFocusedKeyTester}
              />
            </div>
          )}

          {/* Calm honest empty fallback when no active evidence exists yet */}
          {!hasCoreEvidenceBands && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-3 text-xs text-slate-500 sm:px-4 dark:text-slate-400">
              <span>暂未收录该站的独立实测或 24h 模型表现记录，可使用自己的 Key 快速实测验真。</span>
              <div className="flex flex-wrap items-center gap-2.5">
                <Link
                  href="/submit?kind=供Key实测认证"
                  className="inline-flex shrink-0 items-center rounded-md border border-slate-200/90 bg-white px-2.5 py-0.5 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-600 dark:hover:text-blue-300"
                >
                  我是站长 · 申请免费送测（仅登记意向）
                </Link>
                <button
                  type="button"
                  onClick={openFocusedKeyTester}
                  className="shrink-0 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                >
                  立即测 Key →
                </button>
              </div>
            </div>
          )}

          {/* 7) Clean Hairline Disclosures: Seven-Gate Audit, Screenshot Archive, Client CLI/GUI Snippets */}
          {passport && (
            <details className="group px-3.5 py-2.5 sm:px-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[12.5px] font-semibold text-slate-700 hover:text-blue-600 dark:text-slate-200 dark:hover:text-blue-400 [&::-webkit-details-marker]:hidden">
                <div className="flex flex-wrap items-center gap-2">
                  <span>七项公开核验明细</span>
                  <span className="font-normal text-[11px] text-slate-400 tnum">
                    通过 {passport.passCount} 项
                    {passport.failCount > 0 ? ` · ${passport.failCount} 项预警` : ""}
                  </span>
                </div>
                <ChevronDown className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180" />
              </summary>
              <div className="mt-2.5">
                <SevenGateDetailCard passport={passport} defaultExpanded />
              </div>
            </details>
          )}

          <details id="site-shots-section" className="group px-3.5 py-2.5 sm:px-4">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[12.5px] font-semibold text-slate-700 hover:text-blue-600 dark:text-slate-200 dark:hover:text-blue-400 [&::-webkit-details-marker]:hidden">
              <div className="flex flex-wrap items-center gap-2">
                <span>站方页面截图存档</span>
                <span className="font-normal text-[11px] text-slate-400">
                  {station.dossier?.hasShot ? "已收录脱敏实拍" : "查看覆盖状态"}
                </span>
              </div>
              <ChevronDown className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-2.5">
              <SiteShotArchiveCard domainParam={siteId} stationName={station.name} />
            </div>
          </details>

          <details className="group px-3.5 py-2.5 sm:px-4">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[12.5px] font-semibold text-slate-700 hover:text-blue-600 dark:text-slate-200 dark:hover:text-blue-400 [&::-webkit-details-marker]:hidden">
              <span>客户端 CLI / GUI 接入代码</span>
              <ChevronDown className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-2.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <V3SegmentedControl<typeof setupClientTab>
                  value={setupClientTab}
                  onChange={setSetupClientTab}
                  ariaLabel="接入方式"
                  options={[
                    { value: "gui", label: "图形客户端" },
                    { value: "cli", label: "命令行 / IDE" },
                  ]}
                />
                <Link
                  className="text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
                  href={buildSiteSetupHref(primaryModelSlug, primaryRawModel, selectedGroupName)}
                >
                  打开配置中心 →
                </Link>
              </div>
              {setupClientTab === "gui" ? (
                <div className="space-y-2 text-xs text-slate-600 dark:text-slate-300">
                  <p>在官网创建 API Key，然后在 Cherry Studio 或 ChatBox 添加兼容服务，填入接口地址与密钥。</p>
                  <div className="flex flex-wrap gap-3 font-semibold text-blue-600 dark:text-blue-400">
                    <button type="button" disabled={revealing} onClick={() => void handleOutboundVisit("register")} className="hover:underline disabled:opacity-50">
                      去官网创建 Key
                    </button>
                    <button type="button" disabled={revealing} onClick={() => void handleCopyEndpoint("gui-base", "base")} className="hover:underline disabled:opacity-50">
                      {copiedIdx === "gui-base" ? "已复制接口地址" : "复制接口地址"}
                    </button>
                    <button type="button" disabled={revealing} onClick={() => void handleCopyEndpoint("gui-base-v1", "v1")} className="hover:underline disabled:opacity-50">
                      {copiedIdx === "gui-base-v1" ? "已复制带 /v1 地址" : "复制带 /v1 地址"}
                    </button>
                    <button type="button" onClick={openFocusedKeyTester} className="hover:underline">
                      测 Key
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-px border-y border-slate-200/85 bg-slate-200/75 lg:grid-cols-2 dark:border-slate-800 dark:bg-slate-800">
                  {(
                    [
                      {
                        id: "claude-cli",
                        mode: "claude-cli" as const,
                        title: "Claude Code 命令行环境变量",
                        code: `export ANTHROPIC_BASE_URL="${baseUrl}"\nexport ANTHROPIC_AUTH_TOKEN="sk-替换成你在该站创建的令牌"`,
                      },
                      {
                        id: "cursor-openai",
                        mode: "cursor-openai" as const,
                        title: "Cursor / OpenAI SDK 兼容接入参数",
                        code: `Base URL: ${baseUrlV1}\nAPI Key:  sk-替换成你在该站创建的令牌`,
                      },
                    ] as const
                  ).map((snip) => (
                    <div key={snip.id} className="min-w-0 bg-slate-50/75 p-3 dark:bg-slate-950/60">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-800 dark:text-slate-100">
                        <span>{snip.title}</span>
                        <button
                          type="button"
                          disabled={revealing}
                          onClick={() => void handleCopyEndpoint(snip.id, snip.mode)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:border-blue-300 hover:text-blue-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          {copiedIdx === snip.id ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                          <span>{copiedIdx === snip.id ? "已复制" : "一键复制"}</span>
                        </button>
                      </div>
                      <pre className="mt-2 max-w-full overflow-x-auto font-mono text-[11.5px] text-slate-700 dark:text-slate-300">
                        {snip.code}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </details>
        </div>
      </section>

      {/* ===================================================================== */}
      {/* SECTION 4: 30 天走势、同稳平替与社区评价 (Clean flat panels, ZERO nesting) */}
      {/* ===================================================================== */}
      <section
        id="sec-history"
        aria-label={isBadgeDossierMode ? "30 天走势与社区评价" : "30 天走势、同稳平替与社区评价"}
        className="scroll-mt-[112px] space-y-3"
      >
        {/* 1) 30-Day Price & Health Trend Charts */}
        {historyQ.isLoading && (
          <div className="rounded-xl border border-slate-200/90 bg-white py-8 text-center text-xs text-slate-400 dark:border-slate-800 dark:bg-slate-900">
            {isBadgeDossierMode ? "加载 30 天历史走势…" : "加载 30 天历史走势与同行对比…"}
          </div>
        )}
        {historyQ.data && <SiteHistoryCharts history={historyQ.data} />}

        {/* 2) Steady Alternatives Reference (hidden in no-poach ?ref=badge / ?view=dossier mode) */}
        {!isBadgeDossierMode && showSteadyAlternatives && (
          <div className="min-w-0 overflow-hidden rounded-xl border border-amber-200/85 bg-white dark:border-amber-900/60 dark:bg-slate-900">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-amber-100/90 bg-amber-50/45 px-3.5 py-2.5 sm:px-4 dark:border-amber-900/50 dark:bg-amber-950/25">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded bg-amber-100/90 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900 dark:bg-amber-950/70 dark:text-amber-200">
                    <Scale className="h-3 w-3" />
                    稳健对照参考
                  </span>
                  <h2 className="text-[13px] font-semibold text-slate-900 dark:text-white">
                    生产流量对照（1 个自营推荐位 + 1 个自然高稳推荐）
                  </h2>
                </div>
                <p className="text-[11.5px] text-slate-600 dark:text-slate-300">
                  当前站点{steadyReasonParts.join("、")}。您仍可自由访问或小额测试；以下提供同源监控近 30 天高稳对照。
                </p>
              </div>
              <Link
                href="/?scene=production"
                className="shrink-0 whitespace-nowrap text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                查看生产稳态全榜 →
              </Link>
            </div>

            {steadyAlternatives.length > 0 && (
              <div className="grid grid-cols-1 gap-px bg-slate-100 md:grid-cols-2 dark:bg-slate-800 tnum">
                {(["self", "organic"] as const).map((col) => {
                  const colItems = (steadyAlternatives as SteadyAlternative[])
                    .filter((a) => Boolean(a.isSelfOpPlacement ?? a.isSelfOperated) === (col === "self"))
                    .slice(0, 1);
                  return (
                    <div key={col} className="min-w-0 space-y-2 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
                      <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        {col === "self"
                          ? "自营推荐位（固定展示位，非自然排名）"
                          : "自然高稳推荐（按公开指标自然排序）"}
                      </div>
                      {colItems.length === 0 ? (
                        <p className="py-2 text-[11.5px] text-slate-400">
                          暂无可展示的{col === "self" ? "自营推荐位" : "自然高稳站点"}
                        </p>
                      ) : (
                        colItems.map((alt) => {
                          const altHref = `/s/${encodeURIComponent(alt.siteToken || alt.domain)}`;
                          const altSelfProfile = resolveSelfOpProfile(alt.domain);
                          const altSelfUrl = altSelfProfile
                            ? buildSelfOpUrl(`https://${altSelfProfile.canonicalDomain}/`, "steady_alt_card", {
                                content: altSelfProfile.canonicalDomain,
                              })
                            : null;
                          return (
                            <div key={alt.siteToken || alt.domain} className="space-y-2">
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Link
                                      href={altHref}
                                      className="truncate text-[13.5px] font-bold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                                    >
                                      {alt.name}
                                    </Link>
                                    <span
                                      className={`rounded px-1.5 py-px text-[10px] font-semibold ${
                                        alt.isSelfOpPlacement ?? alt.isSelfOperated
                                          ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800"
                                          : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800"
                                      }`}
                                    >
                                      {alt.isSelfOpPlacement ?? alt.isSelfOperated ? "自营推荐位" : "自然高稳"}
                                    </span>
                                    {alt.supportsInvoice && (
                                      <span className="rounded bg-teal-50 px-1.5 py-px text-[10px] font-medium text-teal-700 ring-1 ring-teal-200/75 dark:bg-teal-950/60 dark:text-teal-300">
                                        可开票
                                      </span>
                                    )}
                                  </div>
                                  <div className="mt-0.5 truncate font-mono text-[11px] text-slate-400">
                                    {alt.domain}
                                  </div>
                                </div>
                                <ScoreRingGauge score={alt.score} />
                              </div>

                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-slate-600 dark:text-slate-300">
                                <span>
                                  30天可达{" "}
                                  <strong className="text-emerald-700 dark:text-emerald-400">
                                    {alt.uptime30d != null
                                      ? `${alt.uptime30d >= 99.95 ? "100" : Number(alt.uptime30d.toFixed(1))}%`
                                      : "—"}
                                  </strong>
                                </span>
                                <span className="inline-flex items-center gap-1">
                                  响应 {alt.medianMs ? <LatencyBadge medianMs={alt.medianMs} muted /> : "—"}
                                </span>
                                <span>
                                  {alt.verifLevel === "L2+" ? "实测已核" : "公开报价"}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
                                <span className="truncate text-slate-400">
                                  {alt.modelSlug ? `参考模型：${alt.modelSlug}` : `核验级别：${alt.verifLevel}`}
                                </span>
                                <div className="flex shrink-0 items-center gap-2.5">
                                  {altSelfUrl && altSelfProfile && (
                                    <a
                                      href={altSelfUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-0.5 font-semibold text-blue-700 hover:underline dark:text-blue-300"
                                    >
                                      <span>直达官网</span>
                                      <ExternalLink className="h-3 w-3" />
                                    </a>
                                  )}
                                  <Link
                                    href={altHref}
                                    className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                                  >
                                    查看档案 →
                                  </Link>
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 3) Peer Horizontal Comparison (hidden in no-poach ?ref=badge / ?view=dossier mode) */}
        {!isBadgeDossierMode && historyQ.data && historyQ.data.peers.length > 0 && (
          <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900">
            <V3SectionHeader title="同级别同行横向对比" count={historyQ.data.peers.length} />

            {/* Mobile Peer Flat Rows (< sm) */}
            <div className="divide-y divide-slate-100 sm:hidden dark:divide-slate-800 tnum">
              {historyQ.data.peers.map((p) => {
                const pToken = "siteToken" in p && typeof p.siteToken === "string" ? p.siteToken : undefined;
                const pHref = `/s/${encodeURIComponent(pToken || p.domain)}`;
                return (
                  <div key={`m-${pToken || p.domain}`} className="space-y-1.5 px-3.5 py-2.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <Link href={pHref} className="font-bold text-blue-600 hover:underline break-words dark:text-blue-400">
                          {p.name}
                        </Link>
                        <div className="truncate font-mono text-[11px] text-slate-400">{p.domain}</div>
                      </div>
                      <ScoreRingGauge score={p.score} />
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                      <span className="inline-flex items-center gap-1">
                        <ReferencePrice pct={p.off_pct} />
                      </span>
                      <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                        {p.uptime_30d != null ? `${Math.round(p.uptime_30d)}%` : "—"}
                        {p.median_ms ? ` · ${fmtSecZh(p.median_ms)}` : ""}
                      </span>
                      <span className="text-slate-500">
                        {fmtAgeShort(p.domain_age_days)}
                        {p.traffic_rank ? ` · ${fmtRank(p.traffic_rank)}` : ""}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Peer Table (>= sm) */}
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full text-left text-xs tnum">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/40 text-slate-500 dark:border-slate-800 dark:bg-slate-950/25">
                    <th className="py-2 pl-4 pr-3 font-medium">站点</th>
                    <th className="px-3 py-2 font-medium">综合分</th>
                    <th className="px-3 py-2 font-medium">相对官网价</th>
                    <th className="px-3 py-2 font-medium">近 30 天在线</th>
                    <th className="py-2 pl-3 pr-4 font-medium">资历 / 热度</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {historyQ.data.peers.map((p) => {
                    const pToken = "siteToken" in p && typeof p.siteToken === "string" ? p.siteToken : undefined;
                    const pHref = `/s/${encodeURIComponent(pToken || p.domain)}`;
                    return (
                      <tr key={pToken || p.domain} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
                        <td className="py-2.5 pl-4 pr-3 font-semibold">
                          <Link href={pHref} className="text-blue-600 hover:underline dark:text-blue-400">
                            {p.name}
                          </Link>
                          <span className="ml-1.5 font-mono text-[11px] font-normal text-slate-400">
                            {p.domain}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-bold">
                          <ScoreRingGauge score={p.score} />
                        </td>
                        <td className="px-3 py-2.5">
                          <ReferencePrice pct={p.off_pct} />
                        </td>
                        <td className="px-3 py-2.5 font-medium text-emerald-700 dark:text-emerald-400">
                          {p.uptime_30d != null ? `${Math.round(p.uptime_30d)}%` : "—"}
                          {p.median_ms ? ` · ${fmtSecZh(p.median_ms)}` : ""}
                        </td>
                        <td className="py-2.5 pl-3 pr-4 text-slate-500 dark:text-slate-400">
                          {fmtAgeShort(p.domain_age_days)}
                          {p.traffic_rank ? ` · ${fmtRank(p.traffic_rank)}` : ""}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 4) Community BYOK Telemetry */}
        <SiteCommunityTelemetryCard domainParam={siteId} hideObservations />

        {/* 5) Community Reviews & Submission Form (flat 2-col hairline container, ZERO card-in-card) */}
        <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900">
          <V3SectionHeader
            title="社区评价与真实反馈"
            count={reviewSummary.count}
            right={
              <span className="text-[11px] text-slate-400 tnum">
                系统综合口碑 {reputationScore ?? "—"}/100（独立于站内评价）
              </span>
            }
          />
          <div className="grid grid-cols-1 gap-px bg-slate-100 lg:grid-cols-2 dark:bg-slate-800">
            {/* Left Col: Review Form */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!authToken) {
                  appStore.openAuthGate("免费登录后即可发布你的真实使用评价", "register");
                  return;
                }
                if (comment.trim().length >= 4) reviewMut.mutate();
              }}
              className="min-w-0 space-y-2.5 bg-white p-3.5 sm:p-4 dark:bg-slate-900"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                  <MessageSquare className="h-3.5 w-3.5 text-blue-600" />
                  <span>发布真实使用评价</span>
                </div>
                <div className="flex items-center gap-1">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setRating(n)}
                      aria-label={`${n} 星`}
                      className={`p-0.5 ${n <= rating ? "text-amber-500" : "text-slate-300 dark:text-slate-700"}`}
                    >
                      <Star className="h-4 w-4 fill-current" />
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                rows={3}
                required
                minLength={4}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="说说用这家站的真实体验：稳不稳、扣费准不准、客服响应快不快…"
                className="w-full rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:focus:bg-slate-900"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <input
                  type="text"
                  value={authorLabel}
                  onChange={(e) => setAuthorLabel(e.target.value)}
                  placeholder="昵称（可选）"
                  className="min-h-[32px] w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs sm:w-40 dark:border-slate-700 dark:bg-slate-900"
                />
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-slate-400">最少 4 字</span>
                  <button
                    type="submit"
                    disabled={reviewMut.isPending || comment.trim().length < 4}
                    className="min-h-[32px] rounded-lg bg-blue-600 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {reviewMut.isPending ? "提交中…" : "发布评价"}
                  </button>
                </div>
              </div>
            </form>

            {/* Right Col: Review List (flat divide-y, zero nested boxes) */}
            <div className="min-w-0 bg-white dark:bg-slate-900">
              {reviewsQ.data && reviewsQ.data.reviews.length > 0 ? (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {reviewsQ.data.reviews.map((rv) => (
                    <div key={rv.id} className="px-3.5 py-3 text-xs sm:px-4">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold text-slate-800 dark:text-slate-100">
                          {rv.authorLabel}
                        </span>
                        <span className="shrink-0 text-amber-500">{"★".repeat(rv.rating)}</span>
                      </div>
                      <p className="mt-1 break-words leading-relaxed text-slate-600 dark:text-slate-300">
                        {rv.comment}
                      </p>
                      <div className="mt-1 text-[10.5px] text-slate-400">{formatRelativeTime(rv.createdAt)}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex h-full items-center justify-center p-6 text-center text-xs text-slate-400">
                  暂缺站内用户评价，欢迎分享你的真实使用体验。
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 6) Clean Bottom Enterprise Strip (hidden in no-poach ?ref=badge / ?view=dossier mode) */}
        {!isBadgeDossierMode && !supportsInvoice && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-1 pt-3 dark:border-slate-800">
            <div className="flex items-start gap-2.5 min-w-0">
              <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 ring-1 ring-indigo-200/80 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800">
                <Building2 className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  1–20 人研发团队需要统一账单与增值税专票？
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  当前站点暂未登记开票支持，有团队对公与开票需求可查看自营通道实时报价。
                </p>
              </div>
            </div>
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center shrink-0">
              <Link
                href="/api#team-billing"
                className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-indigo-700 sm:min-h-0"
              >
                自营 API：团队对公与开票 →
              </Link>
              <button
                type="button"
                onClick={() => appStore.openInquiryModal("enterprise", `site-no-invoice:${effectiveDomain}`)}
                className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-white px-3 py-1.5 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-50 sm:min-h-0 dark:border-indigo-800 dark:bg-slate-900 dark:text-indigo-300 dark:hover:bg-indigo-950/60"
              >
                <Building2 className="h-3.5 w-3.5 shrink-0" />
                <span>预约开票对接</span>
              </button>
            </div>
          </div>
        )}

        {/* Independent credit dossier footer when accessed via station owner badge (?ref=badge / ?view=dossier) */}
        {isBadgeDossierMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-3 text-[12px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <span>独立信用档案视图 · 仅展示当前站点公开监测与实测记录</span>
            <Link
              href="/"
              className="font-medium text-slate-600 hover:text-blue-600 hover:underline dark:text-slate-300 dark:hover:text-blue-400"
            >
              查看全市场公开比价 →
            </Link>
          </div>
        )}
      </section>

      <ShareCardModal
        open={shareModalOpen}
        onClose={() => setShareModalOpen(false)}
        station={shareCardStation}
      />
    </div>
  );
}
