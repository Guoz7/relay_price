import { Fragment, useEffect, useState } from "react";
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
  resolveModelBrand,
  standardizeGatewayGroup,
  standardizeModelName,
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
import { SevenGateDetailCard, SmartGateActionButton } from "../components/SevenGateStrip";
import {
  SiteCommunityTelemetryCard,
  SiteLoginStabilityBanner,
  type Evidence,
  type SiteVerifItem,
} from "../components/SiteCommunityTelemetryCard";
import { SiteHistoryCharts } from "../components/SiteHistoryCharts";
import { SiteShotArchiveCard } from "../components/SiteShotArchiveCard";
import { SiteModelShowcaseGrid } from "../components/SiteModelShowcaseGrid";
import { AuthenticityShieldPill, resolveAuthenticityShield } from "../components/StabilityMeter";
import { getUnifiedRating } from "../components/StationIdentity";
import {
  CHECKIN_TIP,
  fmtSiteWeekTokens,
  hasDailyCheckin,
  signupBonusFacts,
  SITE_WEEK_TOKENS_TIP,
  StationZeroOpenDossier,
} from "../components/StationZeroOpenDossier";
import { V3PageHeader, V3KpiStrip, V3WorkspaceFrame, V3Toolbar, V3SectionHeader, V3SegmentedControl, V3EmptyState } from "../components/V3Primitives";
import { ScoreRingGauge, SevenGateBar, SevenDimSparkBars, LatencyBadge, OfficialPriceScaleBar, HeartbeatBarChart } from "../components/MarketDataVisuals";
import { isRateGuarded } from "../components/PriceDisplay";

function ReferencePrice({pct, guarded = false}: {pct:number | null | undefined; guarded?:boolean}) {
  if (guarded) return <span className="text-xs text-amber-700 dark:text-amber-300">汇率待核</span>;
  return pct != null && Number.isFinite(pct) && pct >= 0 ? <OfficialPriceScaleBar compact fold={pct / 10} isFree={pct === 0} /> : "—";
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

/**
 * Re-bases the server's savings percentage onto a simulated monthly cost.
 * The reference price is inferred from the same row (`origMon / (1 - savings%)`), i.e. the official API monthly cost
 * the server compared against. When that reference cannot be inferred we return null instead of falling back to a
 * fixed subscription price (the old ¥133 plan), which produced bogus "省98%" labels.
 */
function calcSimulatedSavingsPct(
  origMon: number | null,
  origSavingsPct: number | null,
  simMon: number | null,
): number | null {
  if (simMon == null || !Number.isFinite(simMon) || simMon < 0) return null;
  if (simMon === 0) return 100;
  if (origMon == null || !(origMon > 0) || origSavingsPct == null || !Number.isFinite(origSavingsPct) || origSavingsPct >= 99) {
    return null;
  }
  const refMonthly = origMon / (1 - origSavingsPct / 100);
  if (!Number.isFinite(refMonthly) || refMonthly <= 0) return null;
  const raw = Math.round((1 - simMon / refMonthly) * 100);
  return raw >= 100 ? 99 : raw;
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
  const decodedParam = decodeURIComponent(params.domain || "").trim();
  const rawParam = decodedParam.startsWith("rp_") ? decodedParam : decodedParam.toLowerCase();
  const { compare, siteTokenMap, authToken, authUnlocked, authUser, vaultOwner, vault, companionExtVersion } =
    useAppStore();
  const qc = useQueryClient();

  const [tab, setTab] = useState<"quotes" | "evidence" | "dossier" | "history">("quotes");
  const [quotesView, setQuotesView] = useState<"showcase" | "table">("showcase");
  const [setupClientTab, setSetupClientTab] = useState<"gui" | "cli">("gui");
  const [selectedGroupName, setSelectedGroupName] = useState<string | null>(urlGroupParam || null);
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
    setSelectedGroupName(urlGroupParam || null);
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
    setRevealed(
      (stationToken ? getCachedReveal(stationToken) : null) ||
        (rawParam ? getCachedReveal(rawParam) : null),
    );
  }, [rawParam, stationToken, urlGroupParam]);

  useEffect(() => {
    setQuickKeyGroup(selectedGroupName || "");
  }, [selectedGroupName]);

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
    enabled: !!rawParam && tab === "quotes",
  });

  const historyQ = useQuery({
    queryKey: ["site-history", rawParam, Boolean(authToken)],
    queryFn: () => fetchSiteHistory(rawParam),
    enabled: !!rawParam && tab === "history",
  });

  const reviewsQ = useQuery({
    queryKey: ["site-reviews", rawParam],
    queryFn: () => fetchSiteReviews(rawParam),
    enabled: !!rawParam && tab === "history",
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
  const loginGroupsCount = station.dossier?.postLoginGroupsCount ?? 0;
  const verifiedModels = station.dossier?.keyVerifiedModels;
  const verifiedCount = verifiedModels?.count ?? 0;
  const coverageLow = verifiedCount > 0 && station.modelCount > 0 && verifiedCount < station.modelCount * 0.5;
  const verifiedProtocolNames: Record<string, string> = {
    anthropic: "Claude 原生", "openai-response": "Codex Responses", gemini: "Gemini 原生", "image-generation": "图像生成",
  };
  const protocolList = verifiedModels?.protocols.map((p) => verifiedProtocolNames[p] ?? p).join(" / ");
  const coverageTitle = [
    "默认 Key 的模型目录，非逐款调用测试",
    protocolList && `实测协议：${protocolList}`,
    verifiedModels?.probedAt && `实测时间：${verifiedModels.probedAt}`,
  ].filter(Boolean).join(" · ");
  const siteId = station.siteToken || rawParam;
  const isStationMasked = Boolean(station.isDomainMasked || isMaskedDomain(station.domain));
  const showMaskUnlock = isStationMasked && !revealed;
  const effectiveDomain = revealed?.domain || station.domain;

  const selfProfile =
    resolveSelfOpProfile(effectiveDomain) ||
    resolveSelfOpProfile(station.domain);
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

  const isProbed = station.verifLevel === "L2+" || station.verifLevel === "L4+";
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

  // Extract human-friendly onboarding & payment facts (RMB-unified) + raw developer profile
  const dp = (station.deepProfile || {}) as Record<string, any>;
  const eng = dp.engine || {};
  const onb = dp.onboarding || {};
  const bil = dp.billing || {};
  const cap = dp.capabilities || {};
  const inf = dp.infra || {};
  const sup = dp.support || {};
  const mods = cap.modalities || {};

  const allPayChips = translatePayMethods([
    ...(station.dossier?.payMethods ?? []),
    ...(passport?.payMethods ?? []),
    ...(Array.isArray(bil.payMethods) ? bil.payMethods : []),
  ]);
  const unitCnyRate = station.topupPrice != null && station.topupPrice > 0 ? station.topupPrice : 1;
  // Legacy public quota is a declaration in station credits, never an observed balance.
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
  const hasTurnstile = Boolean(
    station.dossier?.turnstile === true || passport?.turnstile === true || onb.turnstile === true,
  );
  const requiresInviteCode = Boolean(
    onb.inviteOnly === true || onb.inviteRequired === true || allLoginMethods.includes("邀请码"),
  );
  const displayLoginMethods = requiresInviteCode
    ? allLoginMethods.filter((m) => m !== "邀请码")
    : allLoginMethods;
  const rateGuardedOrExpired =
    isRateGuarded(passport) ||
    Boolean(passport?.rateExpired) ||
    Boolean(passport?.gates?.find((g) => g.key === "rate")?.expired);
  const rateVerifBadge: { label: string; cls: string } = rateGuardedOrExpired
    ? {
        label: "汇率待核实",
        cls: "border-amber-200/90 bg-amber-50/85 text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300",
      }
    : passport?.rateGrade === "L-A" ||
        passport?.rateGrade === "L-B" ||
        passport?.rateFlag === "VERIFIED" ||
        passport?.rateFlag === "MULTI_SOURCE"
      ? {
          label: "汇率已核实",
          cls: "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300",
        }
      : {
          label: "站方自报",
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

  const headerProtocols = (() => {
    const rawProtos: string[] = [];
    const epLower = (station.endpoints || []).map((e) => e.toLowerCase());
    if (cap.responsesApi || epLower.some((e) => e.includes("responses"))) rawProtos.push("responses");
    if (cap.anthropicApi || epLower.some((e) => e.includes("messages") || e.includes("anthropic"))) {
      rawProtos.push("anthropic");
    }
    if (mods.chat > 0 || station.modelCount > 0 || epLower.some((e) => e.includes("chat"))) {
      rawProtos.push("openai");
    }
    if (cap.geminiApi || epLower.some((e) => e.includes("gemini"))) rawProtos.push("gemini");
    const seen = new Set<string>();
    const out: Array<{ key: string; label: string; cls: string; tip: string }> = [];
    for (const p of rawProtos) {
      const chip = normalizeSiteProtocolChip(p);
      if (seen.has(chip.key)) continue;
      seen.add(chip.key);
      out.push(chip);
    }
    return out;
  })();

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
  const hasModelFocus = [focusedSlug, focusedCanonical].some((value) => value?.trim() && value.trim().toLowerCase() !== "unknown");
  // The tester's starter model is not evidence that the station actually offers it.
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

  const intelNotice = dossierExtra
    ? (dossierExtra.fullNotice || "").trim() || (station.dossier?.noticeExcerpt || "").trim()
    : "";
  const intelNoticeLocked = Boolean(
    dossierExtra && !intelNotice && dossierExtra.hasFullNotice && !hasUnlockedDomain,
  );
  const intelLoginMethods = dossierExtra ? translateLoginMethods(dossierExtra.loginMethods) : [];
  const intelLinks: Array<{ key: string; label: string; href: string }> = [];
  const intelCopyContacts: Array<{ key: string; label: string; value: string }> = [];
  if (dossierExtra && hasUnlockedDomain) {
    const docsHref = safeExternalUrl(dossierExtra.docsUrl);
    if (docsHref) intelLinks.push({ key: "docs", label: "站方文档", href: docsHref });
    const shopHref = safeExternalUrl(dossierExtra.shopUrl);
    if (shopHref) intelLinks.push({ key: "shop", label: "充值 / 发卡入口", href: shopHref });
    const supportHref = safeExternalUrl(dossierExtra.supportUrl);
    if (supportHref) intelLinks.push({ key: "support", label: "客服 / 工单", href: supportHref });
    const discordRaw = (dossierExtra.discord || "").trim();
    const discordHref = safeExternalUrl(discordRaw);
    if (discordHref) {
      intelLinks.push({ key: "discord", label: "Discord", href: discordHref });
    } else if (discordRaw && !isMaskedDomain(discordRaw)) {
      intelCopyContacts.push({ key: "discord:0", label: "Discord", value: discordRaw });
    }
    (dossierExtra.qqGroups ?? []).forEach((item, idx) => {
      const val = item.trim();
      if (val && !isMaskedDomain(val)) {
        intelCopyContacts.push({ key: `qq:${idx}`, label: "QQ 群", value: val });
      }
    });
    (dossierExtra.telegram ?? []).forEach((item, idx) => {
      const val = item.trim();
      if (val && !isMaskedDomain(val)) {
        intelCopyContacts.push({ key: `tg:${idx}`, label: "Telegram", value: val });
      }
    });
    (dossierExtra.wechat ?? []).forEach((item, idx) => {
      const val = item.trim();
      if (val && !isMaskedDomain(val)) {
        intelCopyContacts.push({ key: `wx:${idx}`, label: "微信", value: val });
      }
    });
  }
  const intelCounts = dossierExtra
    ? {
        docs: dossierExtra.contactCounts?.docs ?? (dossierExtra.docsUrl?.trim() ? 1 : 0),
        shop: dossierExtra.contactCounts?.shop ?? (dossierExtra.shopUrl?.trim() ? 1 : 0),
        support: dossierExtra.contactCounts?.support ?? (dossierExtra.supportUrl?.trim() ? 1 : 0),
        community:
          dossierExtra.contactCounts?.community ??
          (dossierExtra.qqGroups?.filter((s) => s.trim()).length ?? 0) +
            (dossierExtra.telegram?.filter((s) => s.trim()).length ?? 0) +
            (dossierExtra.wechat?.filter((s) => s.trim()).length ?? 0) +
            (dossierExtra.discord?.trim() ? 1 : 0),
      }
    : null;
  const maskedContactParts = intelCounts
    ? [
        intelCounts.docs > 0 ? "站方文档" : "",
        intelCounts.shop > 0 ? "充值/发卡入口" : "",
        intelCounts.support > 0 ? "客服/工单" : "",
        intelCounts.community > 0
          ? intelCounts.community > 1
            ? `${intelCounts.community} 个客服/社区群`
            : "客服/社区群"
          : "",
      ].filter(Boolean)
    : [];
  const maskedContactSummary = maskedContactParts.join("、");
  const hasIntelContactsRow = Boolean(
    dossierExtra &&
      (!hasUnlockedDomain
        ? maskedContactParts.length > 0
        : intelLinks.length > 0 || intelCopyContacts.length > 0 || maskedContactParts.length > 0),
  );
  const hasIntelSection = Boolean(
    dossierExtra &&
      (intelNotice || intelNoticeLocked || intelLoginMethods.length > 0 || hasIntelContactsRow),
  );

  // Four-dimensional pitfall radar & verified capabilities (consumed from dossierExtra; hidden completely when empty)
  const capFp = dossierExtra?.capability ?? null;
  const billingRatioTxt =
    capFp?.billingRatio != null && Number.isFinite(capFp.billingRatio) && capFp.billingRatio > 0
      ? Number(capFp.billingRatio.toFixed(1)).toString()
      : "";
  const radarCapBadges: Array<{ key: string; label: string; cls: string; title?: string }> = [];
  if (capFp) {
    const emeraldBadgeCls =
      "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300";
    const roseBadgeCls =
      "border-rose-200/85 bg-rose-50/85 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/55 dark:text-rose-300";
    const amberBadgeCls =
      "border-amber-200/85 bg-amber-50/85 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300";
    const blueBadgeCls =
      "border-blue-200/85 bg-blue-50/80 text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/50 dark:text-blue-300";

    // Fail pills first
    if (capFp.errorStillCharged === true) {
      radarCapBadges.push({
        key: "error-charge",
        label: "⚠ 失败也扣钱",
        cls: roseBadgeCls,
        title: "实测请求失败时账户余额仍被扣减",
      });
    }
    if (capFp.billingConsistent === false) {
      radarCapBadges.push({
        key: "billing",
        label: billingRatioTxt ? `⚠ 多扣 ${billingRatioTxt} 倍` : "⚠ 多扣钱",
        cls: roseBadgeCls,
        title: billingRatioTxt ? `实测扣费约为公开标价的 ${billingRatioTxt} 倍` : "实测扣费高于公开标价",
      });
    }
    if (capFp.modelMatch === false) {
      radarCapBadges.push({
        key: "model",
        label: "⚠ 疑似换模型",
        cls: roseBadgeCls,
        title: "实测返回模型与请求模型不一致",
      });
    }
    if (capFp.toolCallOk === false) {
      radarCapBadges.push({
        key: "tool",
        label: "⚠ 调工具失败",
        cls: roseBadgeCls,
        title: "实测工具调用未正常返回",
      });
    }
    if (capFp.rateLimited429 === true) {
      radarCapBadges.push({
        key: "concurrency",
        label: "⚠ 并发易限流",
        cls: roseBadgeCls,
        title: "实测同时发起多路请求时触发限流",
      });
    }
    if (capFp.context16kOk === false) {
      radarCapBadges.push({
        key: "context16k",
        label: "⚠ 长文会截断",
        cls: roseBadgeCls,
        title: "实测长对话内容发生截断或异常",
      });
    }

    // Pass pills
    if (capFp.billingConsistent === true) {
      radarCapBadges.push({
        key: "billing",
        label: "扣费准确 ✓",
        cls: emeraldBadgeCls,
        title: "实测扣费与公开标价一致",
      });
    }
    if (capFp.modelMatch === true) {
      radarCapBadges.push({
        key: "model",
        label: "模型对版 ✓",
        cls: emeraldBadgeCls,
        title: "实测返回模型与标称一致",
      });
    }
    if (capFp.toolCallOk === true) {
      radarCapBadges.push({
        key: "tool",
        label: "工具可用 ✓",
        cls: emeraldBadgeCls,
        title: "实测工具调用正常",
      });
    }
    if (capFp.promptCacheHit === true) {
      radarCapBadges.push({
        key: "cache",
        label: "有缓存 ✓",
        cls: emeraldBadgeCls,
        title: "实测重复对话可命中缓存省钱",
      });
    }
    if (capFp.concurrencyOk === true && capFp.rateLimited429 !== true) {
      radarCapBadges.push({
        key: "concurrency",
        label: "并发稳 ✓",
        cls: emeraldBadgeCls,
        title: "实测多路并发稳定通过",
      });
    }
    if (capFp.context16kOk === true) {
      radarCapBadges.push({
        key: "context16k",
        label: "长文可用 ✓",
        cls: emeraldBadgeCls,
        title: "实测长对话内容完整通过",
      });
    }
    if (capFp.thinkingOk === true) {
      radarCapBadges.push({
        key: "thinking",
        label: "支持思考 ✓",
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
  const peakDropVsOffpeak =
    peakValid && offpeakValid ? tod!.offpeakRate! - tod!.peakRate! : null;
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
      label: "晚高峰 (20–24点)",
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
      label: "白天 (09–20点)",
      rateText: `${fmtRateCompact(dayRateVal)}%`,
      msText:
        todWithMs?.dayMedianMs != null &&
        Number.isFinite(todWithMs.dayMedianMs) &&
        todWithMs.dayMedianMs > 0
          ? `${Math.round(todWithMs.dayMedianMs)}ms`
          : null,
      samplesText: tod!.daySamples && tod!.daySamples > 0 ? `${tod!.daySamples} 次实测` : null,
      rateTone:
        dayRateVal < 90
          ? "text-amber-700 dark:text-amber-300"
          : "text-slate-900 dark:text-slate-100",
      status: null,
    });
  }
  if (offpeakValid) {
    const offpeakRateVal = tod!.offpeakRate!;
    todSlots.push({
      key: "offpeak",
      label: "凌晨 (00–09点)",
      rateText: `${fmtRateCompact(offpeakRateVal)}%`,
      msText:
        todWithMs?.offpeakMedianMs != null &&
        Number.isFinite(todWithMs.offpeakMedianMs) &&
        todWithMs.offpeakMedianMs > 0
          ? `${Math.round(todWithMs.offpeakMedianMs)}ms`
          : null,
      samplesText:
        tod!.offpeakSamples && tod!.offpeakSamples > 0 ? `${tod!.offpeakSamples} 次实测` : null,
      rateTone:
        offpeakRateVal < 90
          ? "text-amber-700 dark:text-amber-300"
          : "text-slate-900 dark:text-slate-100",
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
  const rawPolicyExcerpt = (policyFlags?.excerpt || "").trim();
  const policyExcerpt =
    hasUnlockedDomain && rawPolicyExcerpt && !isMaskedDomain(rawPolicyExcerpt)
      ? rawPolicyExcerpt
      : "";
  const hasPolicyRow = Boolean(
    policyRedlineItems.length > 0 || policyPerkItems.length > 0 || policyExcerpt,
  );

  const ownerCluster =
    dossierExtra?.ownerCluster &&
    Number.isFinite(dossierExtra.ownerCluster.size) &&
    dossierExtra.ownerCluster.size >= 2
      ? dossierExtra.ownerCluster
      : null;
  const clusterSignalLabels: string[] = [];
  if (ownerCluster) {
    for (const raw of ownerCluster.signals ?? []) {
      const label = CLUSTER_SIGNAL_ZH[raw.trim().toLowerCase()];
      if (label && !clusterSignalLabels.includes(label)) {
        clusterSignalLabels.push(label);
      }
    }
  }
  const unlockedClusterSiblings: string[] = [];
  if (ownerCluster && hasUnlockedDomain) {
    const selfDomainLow = effectiveDomain.trim().toLowerCase();
    const seenSib = new Set<string>();
    for (const raw of ownerCluster.siblings ?? []) {
      const clean = raw.trim();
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
      unlockedClusterSiblings.push(clean);
    }
  }

  const scenarioNotes: Array<{ key: string; text: string; tone: "emerald" | "amber" | "rose" | "blue" }> = [];
  const probeFails = [
    capFp?.errorStillCharged === true ? "失败也扣钱" : "",
    capFp?.billingConsistent === false
      ? billingRatioTxt
        ? `多扣了 ${billingRatioTxt} 倍`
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

  const hasRadarSection = Boolean(
    radarCapBadges.length > 0 ||
      todSlots.length > 0 ||
      history90dItems.length > 0 ||
      hasPolicyRow ||
      ownerCluster,
  );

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

  const cluster = inf.ownerCluster as
    | { id?: string; count?: number; siblings?: string[]; signals?: string[] }
    | null
    | undefined;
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
  const verifList = (verifications || (latestVerification ? [latestVerification] : [])) as SiteVerifItem[];
  const observations = (detailQ.data as { observations?: Evidence } | undefined)?.observations ?? null;
  const weekTokInfo = fmtSiteWeekTokens(observations?.publicTelemetry?.weekTokens);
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
  const shieldState = !hasModelFocus && resolvedShield.isAlert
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
      s.ok === 0 || s.passed === 0
        ? "failed"
        : s.passed === 1
          ? "passed"
          : "http_only";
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
    const perfList = observations?.publicTelemetry?.perfByModel ?? [];
    if (!perfList.length) return null;
    const s1 = (slug || "").trim().toLowerCase();
    const s2 = (canonical || "").trim().toLowerCase();
    return (
      perfList.find((m) => {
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
        本模型 24h {bits}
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
          <span>{proof.verdict === "fake" ? "✕ 疑似套壳" : proof.verdict === "downgraded" ? "✕ 疑似降智" : "✕ 验真未通过"}</span>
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
          <span>○ 仅HTTP连通·待验真</span>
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
              ? `✓ 真模型 · ${iqTxt}`
              : "✓ 真模型 · 指纹已验"}
        </span>
      </span>
    );
  };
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
      <div className="space-y-2.5 rounded-lg border border-blue-100/90 bg-slate-50/90 p-3 text-[11px] text-slate-600 dark:border-blue-900/50 dark:bg-slate-950/70 dark:text-slate-300 tnum">
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
          {/* Col 1: Group Policy, Alias & Protocol Support */}
          <div className="space-y-1 rounded-md border border-slate-200/80 bg-white px-2.5 py-2 dark:border-slate-800 dark:bg-slate-900">
            <div className="font-bold text-slate-800 dark:text-slate-100">分组规则与接口契约</div>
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
              <div className="text-[10.5px] text-slate-500">分组说明：{matchedGroup.desc}</div>
            )}
            {matchedGroup?.caveats && matchedGroup.caveats.length > 0 && (
              <div className="rounded bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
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
          <div className="space-y-1 rounded-md border border-slate-200/80 bg-white px-2.5 py-2 dark:border-slate-800 dark:bg-slate-900">
            <div className="font-bold text-slate-800 dark:text-slate-100">24h 模型实况承载</div>
            {perf ? (
              <>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                  {perf.sr != null && (
                    <span className={perf.sr >= 90 ? "font-bold text-emerald-700 dark:text-emerald-400" : "font-bold text-amber-700"}>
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
                暂无单模型 24h 实况聚合流；可参考上方站级 12 次心跳或直接点「实测」发起请求探测。
              </div>
            )}
          </div>

          {/* Col 3: Key IQ, Fingerprint & Multi-Source Probes */}
          <div className="space-y-1 rounded-md border border-slate-200/80 bg-white px-2.5 py-2 dark:border-slate-800 dark:bg-slate-900">
            <div className="font-bold text-slate-800 dark:text-slate-100">
              Key 智商指纹 &amp; 多源探针 ({rowSpots.length + rowVerifs.length} 条)
            </div>
            {rowSpots.length > 0 || rowVerifs.length > 0 ? (
              <div className="space-y-1">
                {rowSpots.slice(0, 2).map((s, si) => {
                  const ok = s.ok === 0 ? false : s.passed === 1 || (s.ok === 1 && s.passed !== 0);
                  return (
                    <div key={`qs-${si}`} className="flex flex-wrap items-center justify-between gap-1 text-[10.5px]">
                      <span className={ok ? "font-semibold text-emerald-700 dark:text-emerald-400" : "font-semibold text-rose-600"}>
                        {ok ? "✓ 请求通过" : "✕ 未通过"} · {s.source_kind}
                      </span>
                      <span>
                        {s.iq_score != null ? `IQ ${s.iq_score}` : ""}
                        {s.authenticity_score != null ? ` · 真伪 ${s.authenticity_score}` : ""}
                        {s.ttft_ms != null ? ` · ${s.ttft_ms}ms` : ""}
                      </span>
                    </div>
                  );
                })}
                {rowVerifs.slice(0, 2).map((v, vi) => (
                  <div key={`qv-${vi}`} className="text-[10.5px]">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      {verifSrcLabels[v.sourceName] || v.sourceName}
                    </span>
                    {v.verdict}
                    {v.iqPassed != null && v.iqTotal != null ? ` · IQ ${v.iqPassed}/${v.iqTotal}` : ""}
                    {v.cacheHitRate != null ? ` · 缓存 ${Math.round(v.cacheHitRate * 100)}%` : ""}
                    {v.summary ? <div className="truncate text-slate-400">{v.summary}</div> : null}
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-slate-400">
                暂缺该模型的独立 Key 指纹记录，建议在上方工具栏使用「测 Key」进行 4 维智商检验。
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };
  const verifSrcLabels: Record<string, string> = {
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

  return (
    <div className="min-w-0 max-w-full [overflow-wrap:anywhere] space-y-3 pb-10">
      {/* Unified SelfApiPage-Aligned Command Header + Necessary First-Hand Bar */}
      <div className="space-y-1.5">
        <V3PageHeader title={station.name} className="[&>div>div]:max-w-full" leading={<ScoreRingGauge score={station.score} isWarn={isWarn} title={unifiedRating.tooltip} />} subtitle={
          <span className="tnum">
            更新 {formatRelativeTime(station.fetchedAt)}
            {loginGroupsCount > 0 && ` · 登录可选 ${loginGroupsCount} 组`}
            {verifiedCount > 0 && ` · Key 实测可调 ${verifiedCount} 款`}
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
        } meta={<>
            <PartnerTierBadge tier={stationPartnerTier} />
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
                  station.status === "active" ? "bg-emerald-500" : station.status === "gateway" ? "bg-blue-500" : "bg-rose-500"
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
            <AuthenticityShieldPill state={shieldState} compact onClick={() => setTab("evidence")} />
            {gift && <span title={gift.title} className={`max-w-full truncate rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ring-1 tnum ${gift.chipCls}`}>{gift.label}</span>}
          </>} actions={<>
            <SmartGateActionButton
              passport={passport}
              domain={effectiveDomain}
              siteToken={station.siteToken}
              name={station.name}
              compact
              className="shrink-0 whitespace-nowrap !rounded-full !px-2.5 !py-1 !text-[11.5px]"
              onOpenPreview={() => appStore.openMiniBrowser(siteId, station.name, station.siteToken)}
              onOpenCompanion={() => appStore.openMiniBrowser(siteId, station.name, station.siteToken)}
              onOpenOutbound={() => void handleOutboundVisit("visit")}
            />
            <button
              type="button"
              onClick={openFocusedKeyTester}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-slate-900 px-2.5 py-1 sm:py-0.5 text-[11.5px] font-semibold text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              <ShieldCheck className="h-3 w-3 shrink-0" /> 测 Key
            </button>
            <details className="relative"><summary className="cursor-pointer text-xs">更多操作</summary><div className="absolute right-0 z-20 mt-1 grid w-32 gap-1 rounded-md border bg-white p-2 shadow dark:border-slate-700 dark:bg-slate-900">
            <Link
              href={buildSiteSetupHref(primaryModelSlug, primaryRawModel, selectedGroupName)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-emerald-200/90 bg-emerald-50/80 px-2.5 py-1 sm:py-0.5 text-[11.5px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
            >
              <Wrench className="h-3 w-3 shrink-0" /> 配客户端
            </Link>
            <Link
              href={buildSitePlaygroundHref(primaryModelSlug, primaryRawModel, selectedGroupName)}
              title={`带入「${station.name}」此线路到实测沙盒`}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-slate-200/90 bg-white px-2.5 py-1 sm:py-0.5 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <FlaskConical className="h-3 w-3 shrink-0" /> 实测
            </Link>
            <button
              type="button"
              onClick={() =>
                appStore.saveQuickSiteToVault({
                  domain: siteId,
                  name: station.name,
                  siteToken: station.siteToken,
                  baseUrl: showMaskUnlock || isMaskedDomain(baseUrl) ? undefined : baseUrl,
                  model: primaryModelSlug || undefined,
                  group: selectedGroupName || undefined,
                })
              }
              title={isSavedInVault ? "已存入我的站点库（在「密码本与工具」管理账号与多 Key）" : "一键收藏到我的站点库，记住这家和当前关注分组"}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 sm:py-0.5 text-[11.5px] font-medium ${
                isSavedInVault
                  ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                  : "border-slate-200/90 bg-white text-slate-700 hover:border-amber-300 hover:text-amber-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              }`}
            >
              <Star className={`h-3 w-3 shrink-0 ${isSavedInVault ? "fill-amber-500 text-amber-500" : ""}`} />{" "}
              {isSavedInVault ? "已存" : "存这家"}
            </button>
            <button
              type="button"
              onClick={handleToggleCompare}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 sm:py-0.5 text-[11.5px] font-medium ${
                isCmp
                  ? "border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                  : "border-slate-200/90 bg-white text-slate-700 hover:border-blue-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              }`}
            >
              <Scale className="h-3 w-3 shrink-0" /> {isCmp ? "已对比" : "+对比"}
            </button>
            <button
              type="button"
              disabled={revealing}
              onClick={() => void handleOutboundVisit("visit")}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-slate-200/90 bg-white px-2.5 py-1 sm:py-0.5 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              去官网 <ArrowUpRight className="h-3 w-3 shrink-0" />
            </button>
              </div></details>
          </>} />
          <V3KpiStrip items={[
            {label: "30 天抓价可达率", value: <button className="inline-flex items-center gap-2" onClick={() => setTab("evidence")}>{station.uptime30d == null ? "待采样" : Math.round(station.uptime30d) + "%"}<HeartbeatBarChart hbStrip={station.hbStrip || ""} muted={isStaleSnapshot} /></button>, hint: totalChecks ? `近 7 天成功 ${okChecks}/${totalChecks} 次` : undefined},
            {label:"站级响应",value:station.medianMs ? <LatencyBadge medianMs={station.medianMs} muted={isStaleSnapshot} /> : "待采样"},
            {label:"七项体检",value:<SevenGateBar passport={passport} onClick={() => setTab("evidence")} />,hidden:!passport},
            {label:"相对官网价",value:<ReferencePrice pct={station.offPct} guarded={isRateGuarded(passport) || !!passport?.gates?.find(g => g.key === "rate")?.expired} />}
          ]} />
      </div>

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

      {/* Screen-1 Core Onboarding, Bonus, Min Top-Up, Payment & Rate Overview (flat single-layer hairline grid) */}
      <section
        aria-label="开户与充值一览"
        className="min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/55 px-3.5 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-950/35">
          <h2 className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">
            开户 · 赠金 · 充值一览
          </h2>
          <button
            type="button"
            onClick={() => setTab("dossier")}
            className="text-[11.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            查看站方档案 →
          </button>
        </div>

        <div className="grid grid-cols-1 gap-px bg-slate-100 sm:grid-cols-2 lg:grid-cols-3 dark:bg-slate-800">
          {/* 1) Signup Bonus & Trial Credit */}
          <div className="min-w-0 bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              注册赠金与试用额度
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] tnum">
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
              {observedBonusUsd == null && !showSeparateDeclaredBonus && !hasCheckin && !station.hasFree && (
                <span className="text-[12px] text-slate-400 dark:text-slate-500">
                  暂未收录赠金（建议先小额充值试跑）
                </span>
              )}
            </div>
          </div>

          {/* 2) Minimum Top-Up Threshold */}
          <div className="min-w-0 bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              最低起充门槛
            </div>
            <div className="mt-1 space-y-0.5 text-[12px] tnum">
              {effectiveMinTopupCny != null ? (
                <div className="flex flex-wrap items-center gap-1.5">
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
                  </span>
                  {effectiveMinTopupCny >= 50 && (
                    <span className="inline-flex items-center rounded border border-amber-200/90 bg-amber-50/85 px-1.5 py-px text-[10.5px] font-medium text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300">
                      门槛偏高
                    </span>
                  )}
                </div>
              ) : minTopupText ? (
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  最低 {minTopupText} 起充
                </div>
              ) : (
                <div className="text-slate-400 dark:text-slate-500">
                  站方未公开起充额（进充值页确认）
                </div>
              )}
              {minTopupExtraNote && (
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {minTopupExtraNote}
                </div>
              )}
            </div>
          </div>

          {/* 3) Supported Payment Methods & Refund Policy */}
          <div className="min-w-0 bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              支持支付方式
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px]">
              {allPayChips.length > 0 ? (
                allPayChips.map((chip) => (
                  <span
                    key={chip}
                    className="inline-flex items-center rounded-md border border-slate-200/85 bg-slate-50/80 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200"
                  >
                    {chip}
                  </span>
                ))
              ) : (
                <span className="text-slate-400 dark:text-slate-500">
                  暂未收录（建议进官网充值页确认）
                </span>
              )}
              {bil.refundPolicy === "refundable" && (
                <span className="inline-flex items-center rounded-md border border-emerald-200/85 bg-emerald-50/80 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/55 dark:text-emerald-300">
                  支持退款
                </span>
              )}
              {(policyRedlineSet.has("no_refund") || bil.refundPolicy === "no_refund") && (
                <span className="inline-flex items-center rounded-md border border-rose-200/85 bg-rose-50/85 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:border-rose-800/75 dark:bg-rose-950/55 dark:text-rose-300">
                  站方明示不退款
                </span>
              )}
            </div>
          </div>

          {/* 4) Top-Up Exchange Rate & Billing Terms */}
          <div className="min-w-0 bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              充值汇率与计费口径
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] tnum">
              {station.topupPrice != null && Number.isFinite(station.topupPrice) && station.topupPrice > 0 ? (
                <>
                  <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                    ¥{Number(station.topupPrice.toFixed(2))} = $1 额度
                  </span>
                  <span
                    title={passport?.rateEvidence || station.topupNote || undefined}
                    className={`inline-flex items-center rounded border px-1.5 py-px text-[10.5px] font-medium ${rateVerifBadge.cls}`}
                  >
                    {rateVerifBadge.label}
                  </span>
                </>
              ) : (
                <span className="text-slate-400 dark:text-slate-500">
                  未公开汇率（进官网充值页确认）
                </span>
              )}
              {supportsInvoice && (
                <span className="inline-flex items-center rounded border border-emerald-200/85 bg-emerald-50/80 px-1.5 py-px text-[10.5px] font-medium text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/55 dark:text-emerald-300">
                  支持对公开票
                </span>
              )}
              {bil.transferEnabled && (
                <span className="inline-flex items-center rounded border border-slate-200/85 bg-slate-50/80 px-1.5 py-px text-[10.5px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
                  支持转额度
                </span>
              )}
            </div>
          </div>

          {/* 5) Onboarding Threshold & Login Methods */}
          <div className="min-w-0 bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              开户门槛与登录方式
            </div>
            <div className="mt-1 space-y-1 text-[12px]">
              {(effectiveRegistrationEnabled !== null ||
                requiresInviteCode ||
                station.dossier?.selfUseMode ||
                onb.affEnabled ||
                hasTurnstile) && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {effectiveRegistrationEnabled === true && (
                    <span className="inline-flex items-center rounded-md border border-emerald-200/85 bg-emerald-50/80 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/55 dark:text-emerald-300">
                      开放注册
                    </span>
                  )}
                  {effectiveRegistrationEnabled === false && (
                    <span className="inline-flex items-center rounded-md border border-rose-200/85 bg-rose-50/85 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:border-rose-800/75 dark:bg-rose-950/55 dark:text-rose-300">
                      暂停注册
                    </span>
                  )}
                  {requiresInviteCode && (
                    <span className="inline-flex items-center rounded-md border border-amber-200/90 bg-amber-50/85 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300">
                      需邀请码
                    </span>
                  )}
                  {station.dossier?.selfUseMode && (
                    <span className="inline-flex items-center rounded-md border border-rose-200/85 bg-rose-50/85 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:border-rose-800/75 dark:bg-rose-950/55 dark:text-rose-300">
                      自用站
                    </span>
                  )}
                  {onb.affEnabled && (
                    <span className="inline-flex items-center rounded-md border border-blue-200/85 bg-blue-50/80 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:border-blue-800/75 dark:bg-blue-950/50 dark:text-blue-300">
                      邀请返佣
                    </span>
                  )}
                  {hasTurnstile && (
                    <span className="inline-flex items-center rounded-md border border-slate-200/85 bg-slate-50/80 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
                      人机校验
                    </span>
                  )}
                </div>
              )}
              {displayLoginMethods.length > 0 ? (
                <div className="text-[11.5px] leading-snug text-slate-600 dark:text-slate-300">
                  {displayLoginMethods.join(" · ")}
                </div>
              ) : (
                effectiveRegistrationEnabled === null &&
                !requiresInviteCode &&
                !station.dossier?.selfUseMode &&
                !onb.affEnabled &&
                !hasTurnstile && (
                  <div className="text-slate-400 dark:text-slate-500">
                    未公开注册说明（进官网确认）
                  </div>
                )
              )}
            </div>
          </div>

          {/* 6) Model Coverage & Protocol Compatibility */}
          <div className="min-w-0 bg-white px-3.5 py-2.5 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              模型覆盖与协议兼容
            </div>
            <div className="mt-1 space-y-1 text-[12px] tnum">
              <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 leading-snug">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  公开 {station.modelCount} 款模型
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
                    （Key 实测可调 {verifiedCount} 款）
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
              {(hasAnthropicProto ||
                hasResponsesProto ||
                hasGeminiProto ||
                (cap.cacheReadCov != null && cap.cacheReadCov > 0)) && (
                <div className="flex flex-wrap items-center gap-1">
                  {hasAnthropicProto && (
                    <span className="inline-flex items-center rounded border border-indigo-200/85 bg-indigo-50/80 px-1.5 py-px font-mono text-[10.5px] font-medium text-indigo-700 dark:border-indigo-800/75 dark:bg-indigo-950/55 dark:text-indigo-300">
                      Anthropic /v1/messages
                    </span>
                  )}
                  {hasResponsesProto && (
                    <span className="inline-flex items-center rounded border border-violet-200/85 bg-violet-50/80 px-1.5 py-px font-mono text-[10.5px] font-medium text-violet-700 dark:border-violet-800/75 dark:bg-violet-950/55 dark:text-violet-300">
                      OpenAI /v1/responses
                    </span>
                  )}
                  {hasGeminiProto && (
                    <span className="inline-flex items-center rounded border border-sky-200/85 bg-sky-50/80 px-1.5 py-px text-[10.5px] font-medium text-sky-700 dark:border-sky-800/75 dark:bg-sky-950/55 dark:text-sky-300">
                      Gemini 原生
                    </span>
                  )}
                  {cap.cacheReadCov != null && cap.cacheReadCov > 0 && (
                    <span className="inline-flex items-center rounded border border-emerald-200/85 bg-emerald-50/80 px-1.5 py-px text-[10.5px] font-medium text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/55 dark:text-emerald-300">
                      缓存读 {cap.cacheReadCov}%
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Top In-Place Action Bar: Get Key & Connect Client (compact by default so facts dominate Screen 1) */}
      <section
        aria-label="快速拿 Key 并接入客户端"
        className="min-w-0 rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-4">
          <h2 className="text-[13px] font-semibold text-slate-900 dark:text-white">
            快速拿 Key 并接入客户端
          </h2>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleOpenWindowForKey}
              className="inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700"
            >
              <Zap className="h-3.5 w-3.5 shrink-0" />
              <span>站内开窗建 Key</span>
            </button>
            {hasUnlockedDomain && deepTokenUrl ? (
              <a
                href={deepTokenUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:text-blue-300"
              >
                <span>直达令牌页建 Key</span>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
              </a>
            ) : (
              <button
                type="button"
                disabled={revealing}
                onClick={() => void handleUnlockDomain()}
                className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-700 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                <Unlock className="h-3.5 w-3.5 shrink-0" />
                <span>{revealing ? "解锁中…" : "解锁直达令牌页"}</span>
              </button>
            )}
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
              className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-lg border border-slate-200/90 bg-slate-50/80 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:text-blue-300"
            >
              <span>贴入已有 Key 验真配端</span>
              {showQuickKeyForm ? (
                <ChevronUp className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0" />
              )}
            </button>
          </div>
        </div>

        {showQuickKeyForm && (
          <>
            <form
              onSubmit={(e) => void handleQuickKeyIngest(e)}
              className="border-t border-slate-100 bg-slate-50/45 px-3.5 py-2.5 sm:px-4 dark:border-slate-800 dark:bg-slate-950/35"
            >
              <div className="mb-2 text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                刚在对方站建好 Key？直接贴入 → 3 秒验真 + 生成配端命令 + 加密存入密码本
              </div>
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
                    placeholder="贴入 sk-... 仅存本地加密密码本，不上传明文"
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
                  className={`mt-1.5 text-[11.5px] ${
                    quickKeyMsg.tone === "error"
                      ? "text-rose-600 dark:text-rose-400"
                      : "text-emerald-700 dark:text-emerald-300"
                  }`}
                >
                  {quickKeyMsg.text}
                </p>
              )}
            </form>

            {!companionExtVersion && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-3.5 py-2 text-[11.5px] text-slate-500 sm:px-4 dark:border-slate-800 dark:text-slate-400">
                <span className="min-w-0">
                  安装 60KB 中转雷达伴侣，可免切站直接在站内一键建 Key 并同步余额
                </span>
                <button
                  type="button"
                  onClick={() => appStore.setExtInstallModalOpen(true)}
                  className="shrink-0 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                >
                  安装伴侣 →
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* Station Complete Intelligence (hairline strip consuming dossierExtra; hidden completely when empty) */}
      {hasIntelSection && (
        <section
          aria-label="站方完整情报"
          className="min-w-0 rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/55 px-3.5 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-950/35">
            <h2 className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">
              站方完整情报
            </h2>
            {station.dossier?.lastAnnouncementAt && (
              <span className="text-[11px] text-slate-400 tnum">
                公告更新 {station.dossier.lastAnnouncementAt}
              </span>
            )}
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {(intelNotice || intelNoticeLocked) && (
              <div className="px-3.5 py-2.5 sm:px-4">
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

            {intelLoginMethods.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 sm:px-4">
                <span className="shrink-0 text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                  支持登录方式
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {intelLoginMethods.map((label) => (
                    <span
                      key={label}
                      className="inline-flex items-center rounded-md border border-slate-200/85 bg-slate-50/80 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200"
                    >
                      {label}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {hasIntelContactsRow && (
              <div className="space-y-2 px-3.5 py-2.5 sm:px-4">
                <div className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                  官方直达与社区客服
                </div>
                {!hasUnlockedDomain ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-slate-600 dark:text-slate-300">
                    <span>已收录 {maskedContactSummary}，解锁后可直达</span>
                    <button
                      type="button"
                      disabled={revealing}
                      onClick={() => void handleUnlockDomain()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-200 bg-blue-50/75 px-2.5 py-1 text-[11.5px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                    >
                      <Unlock className="h-3 w-3" />
                      <span>{revealing ? "解锁中…" : "解锁直达"}</span>
                    </button>
                  </div>
                ) : intelLinks.length > 0 || intelCopyContacts.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {intelLinks.map((lnk) => (
                      <a
                        key={lnk.key}
                        href={lnk.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-blue-700 transition-colors hover:border-blue-300 hover:bg-blue-50/60 dark:border-slate-700 dark:bg-slate-900 dark:text-blue-300 dark:hover:border-blue-700"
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
                          className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-slate-200/85 bg-slate-50/75 px-2.5 py-1 text-[11.5px] text-slate-700 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200"
                        >
                          <span className="shrink-0 text-slate-500 dark:text-slate-400">{item.label}</span>
                          <span className="min-w-0 break-all font-mono font-medium select-all">{item.value}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopyContact(item.key, item.value)}
                            title={isThisFailed ? "浏览器拒绝剪贴板写入，请手动选中复制" : `复制 ${item.label}`}
                            className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors ${
                              isThisCopied
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : isThisFailed
                                  ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                  : "text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/50"
                            }`}
                          >
                            {isThisCopied ? (
                              <>
                                <Check className="h-3 w-3 shrink-0" />
                                <span>已复制</span>
                              </>
                            ) : isThisFailed ? (
                              <span>复制失败</span>
                            ) : (
                              <>
                                <Copy className="h-3 w-3 shrink-0" />
                                <span>复制</span>
                              </>
                            )}
                          </button>
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-[12px] text-slate-500 dark:text-slate-400">
                    已收录 {maskedContactSummary}，可在对方官网控制台查看
                  </p>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Four-Dimensional Pitfall Radar & Verified Capabilities (single-layer hairline panel; hidden when empty) */}
      {hasRadarSection && (
        <section
          aria-label="实测避坑报告"
          className="min-w-0 rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/55 px-3.5 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-950/35">
            <h2 className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">
              实测避坑报告
            </h2>
            {capProbeMeta && radarCapBadges.length > 0 && (
              <span className="max-w-full truncate font-mono text-[11px] text-slate-400 tnum dark:text-slate-500">
                {capProbeMeta}
              </span>
            )}
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {radarCapBadges.length > 0 && (
              <div className="space-y-1.5 px-3.5 py-2.5 sm:px-4">
                <div className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                  平台真号实测
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {radarCapBadges.map((item) => (
                    <span
                      key={item.key}
                      title={item.title}
                      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium tnum ${item.cls}`}
                    >
                      {item.label}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {(todSlots.length > 0 || history90dItems.length > 0) && (
              <div className="space-y-2.5 px-3.5 py-2.5 sm:px-4">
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
                          className="min-w-0 py-2 first:pt-0 last:pb-0 sm:px-3 sm:py-0 sm:first:pl-0 sm:last:pr-0"
                        >
                          <div className="text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                            {slot.label}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 tnum">
                            <span className={`text-[15px] font-bold leading-tight ${slot.rateTone}`}>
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
                      todSlots.length > 0
                        ? "border-t border-slate-100 pt-2 dark:border-slate-800"
                        : ""
                    }`}
                  >
                    <span className="shrink-0 text-[11px] font-medium text-slate-400 dark:text-slate-500">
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

            {hasPolicyRow && (
              <div className="space-y-2 px-3.5 py-2.5 sm:px-4">
                <div className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                  封号红线与政策边界
                </div>
                {(policyRedlineItems.length > 0 || policyPerkItems.length > 0) && (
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
                  </div>
                )}
                {policyExcerpt && (
                  <p className="border-l-2 border-slate-200 pl-2.5 text-[11.5px] leading-relaxed text-slate-500 break-words dark:border-slate-700 dark:text-slate-400">
                    “{policyExcerpt}”
                  </p>
                )}
              </div>
            )}

            {ownerCluster && (
              <div className="space-y-2 px-3.5 py-2.5 sm:px-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                    同主关联图谱
                  </span>
                  <span className="text-[12px] font-semibold text-slate-800 tnum dark:text-slate-100">
                    同源关联共 {ownerCluster.size} 个域名
                  </span>
                  {clusterSignalLabels.map((sig) => (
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

            {topScenarioNotes.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-slate-50/45 px-3.5 py-2 text-[11.5px] sm:px-4 dark:bg-slate-950/30">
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
        </section>
      )}

      {/* Unified Tabbed Workspace (Exact SelfApiPage structure: Tabs -> Toolbar & Alerts FIRST -> 3 Showcase Cards + Full Quotes Table) */}
      <V3WorkspaceFrame overflowVisible><div id="site-quotes-section" className="min-w-0">
        <V3Toolbar><V3SegmentedControl<typeof tab> ariaLabel="站点档案" value={tab} onChange={setTab} options={[
          {value:"quotes",label:"模型报价",count:station.modelCount},{value:"evidence",label:"实测记录"},{value:"dossier",label:"站方档案"},{value:"history",label:"历史与评价",count:reviewSummary.count}
        ]} /></V3Toolbar>

        {/* Tab 1: Toolbar FIRST -> Warnings -> 3-Card Flagship Showcase -> Full Searchable Table */}
        {tab === "quotes" && (
          <>
            {/* Row A: Full Coverage Group Filter Pills + View Switch */}
            <V3Toolbar>
              <V3SegmentedControl ariaLabel="报价分组" value={selectedGroupName ?? ""} options={[{value:"",label:"全部分组"},...station.groups.map(g => ({value:g.name,label:g.name + " ×" + g.ratio,title:g.desc || g.caveats.join("；")}))]} onChange={name => {setSelectedGroupName(name === selectedGroupName ? null : name || null); setQPage(1); setExpandedQuoteKey(null);}} />
              <V3SegmentedControl<typeof quotesView> ariaLabel="报价视图" value={quotesView} onChange={setQuotesView} options={[{value:"showcase",label:"精选 + 全表"},{value:"table",label:"仅全表"}]} />
            </V3Toolbar>

            {/* Row B: Search + Lane + Channel Filter + Live Check + Stale Warning BEFORE Cards & Table */}
            <V3Toolbar className="!block space-y-2">
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                  <div className="relative w-full sm:w-auto">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={qSearch}
                      onChange={(e) => {
                        setQSearch(e.target.value);
                        setQPage(1);
                      }}
                      placeholder="搜模型名，如 claude / gpt / deepseek"
                      className="min-h-[34px] sm:min-h-0 w-full sm:w-64 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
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
                        ? `✓ 只看选中: ${urlModelParam}`
                        : `聚焦选中: ${urlModelParam}`}
                    </button>
                  )}
                  <select
                    value={qLane}
                    onChange={(e) => {
                      setQLane(e.target.value);
                      setQPage(1);
                    }}
                    className="min-h-[34px] sm:min-h-0 w-full sm:w-auto rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="all">全部分组类型</option>
                    <option value="standard">仅常规主力线路</option>
                    <option value="caveat">低价 / 特惠分组</option>
                  </select>
                </div>
                <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2">
                  <button
                    type="button"
                    disabled={liveChecking}
                    onClick={() => void handleLivePriceCheck()}
                    className="inline-flex min-h-[32px] sm:min-h-0 items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50/80 px-2.5 py-1 text-xs font-bold text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-60 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/60"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${liveChecking ? "animate-spin" : ""}`} />
                    {liveChecking ? "直连官网核对中…" : "实时核对官网最新价"}
                  </button>
                  {quotesQ.data && (
                    <span className="text-xs text-slate-500 tnum">
                      共 {quotesQ.data.pagination.total} 条 · 第 {quotesQ.data.pagination.page}/{quotesQ.data.pagination.totalPages} 页
                    </span>
                  )}
                </div>
              </div>

              {(bil.modelPlazaQuotaDisplay ||
                (station.topupNote && /配额|未改|发卡|套餐/.test(station.topupNote)) ||
                isStaleSnapshot) && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-200/80 bg-amber-50/75 px-3 py-1.5 text-[11.5px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <div className="space-y-0.5 leading-snug">
                    {bil.modelPlazaQuotaDisplay && (
                      <div className="font-semibold">
                        原站使用站内余额计价，下表已换算为人民币。
                      </div>
                    )}
                    {station.topupNote && /配额|未改|发卡|套餐/.test(station.topupNote) && (
                      <div>计价口径：{station.topupNote}</div>
                    )}
                    {isStaleSnapshot && (
                      <div>当前快照已超 48 小时，可点击上方「实时核对官网最新价」直连该站公开接口复核最新价格。</div>
                    )}
                  </div>
                </div>
              )}
            </V3Toolbar>

            {quotesView === "showcase" && !qSearch && qLane === "all" && quoteChannels.length === 0 && qPage === 1 && (
              <div className="px-4 pt-3.5">
                <SiteModelShowcaseGrid
                  flagshipQuotes={orderedFlagshipQuotes}
                  groupQuoteRows={quotesQ.data?.rows}
                  quotesLoading={quotesQ.isLoading}
                  station={station}
                  passport={passport}
                  selectedGroupName={selectedGroupName}
                  urlModelParam={urlModelParam}
                  copiedIdx={copiedIdx}
                  observations={observations}
                  verifList={verifList}
                  onCopyId={(k, txt) => void handleCopyModelId(k, txt)}
                  buildSetupHref={(slug, raw) => buildSiteSetupHref(slug, raw, selectedGroupName)}
                  buildPlaygroundHref={(slug, raw) => buildSitePlaygroundHref(slug, raw, selectedGroupName)}
                  onInspectRow={(item) => {
                    setQSearch(item.canonical);
                    setQPage(1);
                    setExpandedQuoteKey(`q:${item.modelSlug}:${item.lane}:${item.groupName}`);
                    const el = document.getElementById("site-all-quotes-table");
                    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                />
              </div>
            )}
            <div id="site-all-quotes-table">
              <V3SectionHeader title="模型报价" count={quotesQ.data?.pagination.total} right={verifiedCount > 0 ? (
                <span
                  title={coverageTitle}
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium tnum ${coverageLow
                    ? "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                    : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"}`}
                >
                  实测可调 {verifiedCount}{coverageLow && ` / 公开 ${station.modelCount}`} 款
                </span>
              ) : null} />
              <div className="p-4">

            {availableQuoteChannels.length > 0 && (
              <div className="mb-3 flex flex-nowrap sm:flex-wrap items-center gap-1.5 overflow-x-auto rp-no-scrollbar rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-[11.5px] dark:border-slate-800 dark:bg-slate-950/40">
                <span className="shrink-0 whitespace-nowrap font-semibold text-slate-500 dark:text-slate-400">渠道来源筛选：</span>
                <button
                  type="button"
                  onClick={() => {
                    setQuoteChannels([]);
                    setQPage(1);
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    quoteChannels.length === 0
                      ? "border-slate-900 bg-slate-900 text-white dark:border-blue-600 dark:bg-blue-600"
                      : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  全部渠道
                </button>
                {availableQuoteChannels.map((tagId) => {
                  const meta = CHANNEL_TAG_MAP[tagId];
                  const active = quoteChannels.includes(tagId);
                  return (
                    <button
                      key={tagId}
                      type="button"
                      onClick={() => toggleQuoteChannel(tagId)}
                      title={meta ? `${meta.label}（点击切换该渠道模型筛选）` : tagId}
                      className={`shrink-0 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        active
                          ? "border-blue-600 bg-blue-600 text-white shadow-2xs"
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
                    className="ml-auto shrink-0 whitespace-nowrap inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                  >
                    <X className="h-3 w-3" /> 清空
                  </button>
                )}
              </div>
            )}

            {liveCheckErr && (
              <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50/80 px-3.5 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
                实时核对未完成：{liveCheckErr}
              </div>
            )}

            {liveCheck && (
              <div
                className={`mb-3 rounded-xl border p-3.5 text-xs ${
                  liveCheck.wafBlocked || !liveCheck.reachable
                    ? "border-amber-200 bg-amber-50/75 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200"
                    : liveCheck.hasDrift
                      ? "border-rose-200 bg-rose-50/75 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-200"
                      : "border-emerald-200 bg-emerald-50/75 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-200"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
                  <span>{liveCheck.summary}</span>
                  <span className="font-mono text-[11px] font-normal opacity-80">
                    核对时间 {formatRelativeTime(liveCheck.checkedAt)}
                    {liveCheck.cached ? "（60s 内缓存）" : "（刚刚直连）"}
                  </span>
                </div>
                {liveCheck.reachable && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] opacity-90 tnum">
                    <span>实时公开模型：{liveCheck.live.modelCount ?? "—"} 款</span>
                    <span>
                      折算比例：¥{liveCheck.live.effectiveTopupPrice ?? "—"}
                      {liveCheck.live.topupAdjustedFrom73 ? "（已修正未改默认 7.3 → 1:1 账面）" : ""}
                    </span>
                    {liveCheck.live.modelPlazaQuotaDisplay && (
                      <span className="font-bold">原站以站内余额显示价格</span>
                    )}
                  </div>
                )}
                {liveCheck.live.samples.length > 0 && (
                  <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3 tnum">
                    {liveCheck.live.samples.map((s) => {
                      const liveCopyKey = `live:${s.model}:${s.group}`;
                      return (
                        <div
                          key={`${s.model}-${s.group}`}
                          className="min-w-0 rounded-lg bg-white/85 px-2.5 py-1.5 text-[11px] text-slate-700 dark:bg-slate-950/70 dark:text-slate-200"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleCopyModelId(liveCopyKey, s.model)}
                              title={`点击一键复制原站实时调用名：${s.model}`}
                              className="inline-flex min-w-0 items-center gap-1 truncate font-mono font-bold hover:text-blue-600 dark:hover:text-blue-400"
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
                            <span className="font-mono font-bold tnum text-slate-900 dark:text-white">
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

            {/* Mobile Model Quote Cards (< md, eliminates 777px sideways table drag) */}
            <div className="space-y-2.5 md:hidden tnum">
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
                return (
                  <div
                    key={`m-${r.model_slug}-${r.lane}-${r.group_name}`}
                    className="min-w-0 rounded-xl border border-slate-200/85 bg-white p-3 space-y-2 dark:border-slate-800 dark:bg-slate-950/60"
                  >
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
                            <div className="inline-flex max-w-full items-center rounded border border-amber-300/90 bg-amber-50/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-800 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-300">
                              <span className="truncate">改名/前缀: {copyModelId}</span>
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-[13.5px] font-mono font-extrabold whitespace-nowrap text-slate-900 dark:text-white">
                          {r.kind === "call"
                            ? `${fmtMoney(r.call_cny)}/次`
                            : r.monthly_cny != null
                              ? `${fmtMoney(r.monthly_cny)}/月`
                              : "—"}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {r.kind === "call" ? "按次计费" : "估算月费"}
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

                    <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50/90 px-2.5 py-1.5 text-[11px] dark:bg-slate-900/70">
                      <div className="min-w-0">
                        <div className="text-[10px] text-slate-400">按量单价 (输入/输出)</div>
                        <div className="font-semibold text-slate-700 dark:text-slate-200 truncate">
                          {r.kind === "token" ? `${fmtMoney(r.input_cny)} / ${fmtMoney(r.output_cny)}` : "按次计费"}
                        </div>
                      </div>
                      <div className="min-w-0 text-right">
                        <div className="text-[10px] text-slate-400">缓存读 (每百万)</div>
                        <div className="font-semibold text-slate-600 dark:text-slate-300">
                          {r.cache_cny != null ? fmtMoney(r.cache_cny) : "—"}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => void handleCopyModelId(rowCopyKey, copyModelId)}
                        className={`inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors ${
                          copiedIdx === rowCopyKey
                            ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : "border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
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
                        className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-lg border border-emerald-200/90 bg-emerald-50/80 px-2 py-1 text-[11px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/55 dark:text-emerald-300"
                      >
                        <Wrench className="h-3 w-3 shrink-0" /> 配端
                      </Link>
                      <Link
                        href={buildSitePlaygroundHref(r.model_slug, copyModelId, r.group_name)}
                        className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                      >
                        <FlaskConical className="h-3 w-3 shrink-0" /> 实测
                      </Link>
                      <button
                        type="button"
                        onClick={() => setExpandedQuoteKey((prev) => (prev === rowCopyKey ? null : rowCopyKey))}
                        aria-expanded={expandedQuoteKey === rowCopyKey}
                        className="inline-flex min-h-[34px] items-center justify-center gap-0.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                      >
                        {expandedQuoteKey === rowCopyKey ? (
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
                    {expandedQuoteKey === rowCopyKey && (
                      <div className="pt-1">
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

            {/* Desktop Model Quotes Table (>= md, untouched) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs tnum">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                    <th className="py-2 pr-3">模型名称 / 调用名</th>
                    <th className="px-3 py-2">分组</th>
                    <th className="px-3 py-2 text-right">月估 / 按次</th>
                    <th className="px-3 py-2 text-right">按量单价（输入 / 输出·每百万）</th>
                    <th className="px-3 py-2 text-right">缓存读</th>
                    <th className="py-2 pl-3 text-right whitespace-nowrap">10秒直用</th>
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
                        <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 pr-3">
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
                        <td className="px-3 py-2.5 text-right font-mono font-extrabold whitespace-nowrap text-slate-900 dark:text-white">
                          {r.kind === "call"
                            ? `${fmtMoney(r.call_cny)}/次`
                            : r.monthly_cny != null
                              ? `${fmtMoney(r.monthly_cny)}/月`
                              : "—"}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap text-slate-600 dark:text-slate-300">
                          {r.kind === "token" ? `${fmtMoney(r.input_cny)} / ${fmtMoney(r.output_cny)}` : "按次计费"}
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap text-slate-500">
                          {r.cache_cny != null ? fmtMoney(r.cache_cny) : "—"}
                        </td>
                        <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1">
                            <Link
                              href={buildSiteSetupHref(r.model_slug, copyModelId, r.group_name)}
                              className="inline-flex items-center gap-0.5 rounded-md border border-emerald-200/90 bg-emerald-50/75 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/55 dark:text-emerald-300"
                              title={`带入 ${station.name} + ${copyModelId}，10 秒复制客户端配置`}
                            >
                              <Wrench className="h-2.5 w-2.5" /> 配客户端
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
                        <tr className="bg-slate-50/50 dark:bg-slate-900/40">
                          <td colSpan={6} className="px-3 py-2.5">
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
              <div className="mt-3 flex items-center justify-between sm:justify-end gap-2">
                <button
                  type="button"
                  disabled={qPage <= 1}
                  onClick={() => setQPage((p) => Math.max(1, p - 1))}
                  className="min-h-[36px] sm:min-h-0 rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold disabled:opacity-40 dark:border-slate-700"
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={qPage >= quotesQ.data.pagination.totalPages}
                  onClick={() => setQPage((p) => p + 1)}
                  className="min-h-[36px] sm:min-h-0 rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold disabled:opacity-40 dark:border-slate-700"
                >
                  下一页
                </button>
              </div>
            )}
          </div>
            </div>
          </>
        )}
        {/* Tab 2: Dedicated first-hand evidence and channel checks */}
        {tab === "evidence" && (
          <div className="space-y-4 p-4 sm:p-5">
            <V3SectionHeader title="实测与稳定性" />
            <div id="site-login-stability">
              <SiteLoginStabilityBanner
                data={observations}
                verifications={verifList}
                defaultExpanded
                onOpenKeyTester={openFocusedKeyTester}
              />
            </div>
            {passport && <SevenGateDetailCard passport={passport} defaultExpanded />}
            <div id="site-shots-section" className="space-y-2">
              <SiteShotArchiveCard domainParam={siteId} stationName={station.name} />
            </div>
            <SiteCommunityTelemetryCard domainParam={siteId} hideObservations />
          </div>
        )}

        {/* Tab 3: Full Dossier, 7-Dim Breakdown, Hidden Costs & 3-Step Onboarding */}
        {tab === "dossier" && (
          <div className="space-y-5 p-4 sm:p-5">
            <details className="border-b border-slate-200 py-2 dark:border-slate-800">
              <summary className="cursor-pointer text-sm font-semibold">客户端接入指引</summary>
              <V3Toolbar><V3SegmentedControl<typeof setupClientTab> value={setupClientTab} onChange={setSetupClientTab} ariaLabel="接入方式" options={[{value:"gui",label:"图形客户端"},{value:"cli",label:"命令行 / IDE"}]} />
                <Link className="text-xs text-blue-600 dark:text-blue-400" href={buildSiteSetupHref(primaryModelSlug, primaryRawModel, selectedGroupName)}>打开配置中心 →</Link>
              </V3Toolbar>
              {setupClientTab === "gui" ? (
                <div className="space-y-2 py-2 text-xs">
                  <p>在官网创建 API Key，然后在 Cherry Studio 或 ChatBox 添加兼容服务，填入接口地址与密钥。</p>
                  <div className="flex flex-wrap gap-3 text-blue-600 dark:text-blue-400">
                    <button disabled={revealing} onClick={() => void handleOutboundVisit("register")}>去官网创建 Key</button>
                    <button disabled={revealing} onClick={() => void handleCopyEndpoint("gui-base","base")}>{copiedIdx === "gui-base" ? "已复制" : "复制接口地址"}</button>
                    <button disabled={revealing} onClick={() => void handleCopyEndpoint("gui-base-v1","v1")}>{copiedIdx === "gui-base-v1" ? "已复制" : "复制带 /v1 地址"}</button>
                    <button onClick={openFocusedKeyTester}>测 Key</button>
                  </div>
                </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3.5 lg:grid-cols-2">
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
              <div
                key={snip.id}
                className="min-w-0 rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-950"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
                  <span>{snip.title}</span>
                  <button
                    type="button"
                    disabled={revealing}
                    onClick={() => void handleCopyEndpoint(snip.id, snip.mode)}
                    className="inline-flex items-center gap-1 rounded-md bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-700 ring-1 ring-slate-200 hover:text-blue-600 disabled:opacity-60 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700"
                  >
                    {copiedIdx === snip.id ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                    {copiedIdx === snip.id ? "已复制" : "一键复制"}
                  </button>
                </div>
                <pre className="mt-2 max-w-full overflow-x-auto font-mono text-[11.5px] text-slate-700 dark:text-slate-300">
                  {snip.code}
                </pre>
              </div>
            ))}
          </div>
        )}
            </details>

            <StationZeroOpenDossier
              dossier={station.dossier}
              channelTags={station.channelTags}
              siteId={station.siteToken || station.domain}
              mode="full-card"
              onTagClick={(tag) => {
                toggleQuoteChannel(tag);
                setTab("quotes");
              }}
              onOpenShots={() => setTab("evidence")}
            />

            {station.dims.length > 0 && (
              <section>
                <V3SectionHeader title="七维评分" right={<span aria-hidden="true" className="pointer-events-none"><SevenDimSparkBars compact dims={station.dims.map(d => d.score)} /></span>} />
                <dl className="flex flex-wrap gap-x-4 gap-y-1 p-3 text-xs tnum">{station.dims.map(d => <div key={d.key} title={d.note || undefined}><dt className="inline text-slate-500 dark:text-slate-400">{d.label} </dt><dd className="inline">{Math.round(d.score)}</dd></div>)}</dl>
              </section>
            )}

            <section>
              <V3SectionHeader title="隐性成本与风险" />
              <V3KpiStrip items={[
                {label:"停服与重试风险",value:hiddenCosts.retryLabel},
                {label:"首字等待体验",value:hiddenCosts.ttftLabel},
                {label:"计费透明度",value:hiddenCosts.billingStars + "/5",hint:hiddenCosts.billingLabel},
                {label:"企业采购",value:[hiddenCosts.hasInvoice && "发票",hiddenCosts.hasContract && "合同",hiddenCosts.hasSla && "服务协议"].filter(Boolean).join(" / ") || "暂无登记",hint:hiddenCosts.missingCompliance.join(" · ")}
              ]} />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>隐性成本模型对平台自营与所有第三方中转站采用完全一致的公开指标，零差异化豁免。</span>
              <Link href="/governance" className="font-medium text-blue-600 hover:underline dark:text-blue-400">
                查看评分与透明治理规则 →
              </Link>
            </div>
            </section>

      {/* Verified Self-Operated Commitment Card (strictly real verified facts + live metrics, zero fabricated SLA) */}
      {isSelfOperated && selfProfile && (
        <section className="min-w-0 overflow-hidden rounded-xl border border-blue-200/85 bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-blue-900/60 dark:bg-slate-900">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white">
                  <FileCheck2 className="h-3 w-3" />
                  平台自营 · 履约承诺卡
                </span>
                <span className="text-sm font-bold text-slate-900 dark:text-white">{selfProfile.brand}</span>
                <span className="text-xs text-slate-500 dark:text-slate-400">{selfProfile.tagline}</span>
              </div>
              <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">
                {selfProfile.pricingModelSummary}
              </p>
            </div>

            <V3KpiStrip items={[{label:"30 天可达率",value:station.uptime30d == null ? "待采样" : station.uptime30d + "%"}, {label:"接口中位响应",value:<LatencyBadge medianMs={station.medianMs} muted={isStaleSnapshot} />}]} />
          </div>

          <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {selfProfile.verifiedCommitments.map((item) => (
              <div
                key={item.title}
                className="rounded-xl border border-blue-100/90 bg-white/90 p-3 dark:border-blue-900/50 dark:bg-slate-950/60"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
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

          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-blue-100/80 pt-3 text-xs dark:border-blue-900/50">
            <div className="flex flex-wrap items-center gap-3">
              <Link href="/governance" className="font-semibold text-blue-700 hover:underline dark:text-blue-300">
                算法透明与零加权声明 →
              </Link>
              <Link href="/business" className="font-semibold text-blue-700 hover:underline dark:text-blue-300">
                企业采购：统一账单与开票说明 →
              </Link>
            </div>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <a
                href={buildSelfOpUrl(`https://${selfProfile.canonicalDomain}/`, "site_detail_fulfillment", {
                  content: selfProfile.canonicalDomain,
                })}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[36px] flex-1 sm:min-h-0 sm:flex-initial items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <span>直达 {selfProfile.brand} 官网</span>
                <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              </a>
              <button
                type="button"
                onClick={() => appStore.openInquiryModal("enterprise", `site-self:${effectiveDomain}`)}
                className="inline-flex min-h-[36px] flex-1 sm:min-h-0 sm:flex-initial items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300 dark:hover:bg-blue-950/60"
              >
                <Building2 className="h-3.5 w-3.5 shrink-0" />
                预约团队开票对接
              </button>
            </div>
          </div>
        </section>
      )}

            <section id="dev-tech-dossier" className="rounded-xl border border-slate-200/85 bg-white p-4 space-y-3 dark:border-slate-800 dark:bg-slate-900">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">开发者与服务器线路底细</h3>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {eng.system && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  接口服务软件：{eng.system}
                  {eng.version ? ` ${eng.version}` : ""}
                </span>
              )}
              {cluster && cluster.count && cluster.count >= 2 && (
                <span
                  className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                  title={cluster.signals?.length ? `归因依据：${cluster.signals.join(" / ")}` : undefined}
                >
                  同源运营集群 · 关联 {cluster.count} 站
                  {cluster.signals && cluster.signals.length > 0 ? `（${cluster.signals.slice(0, 2).join("·")}）` : ""}
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-2 lg:grid-cols-4">
            {/* Col 1: Onboarding & Registration */}
            <div className="min-w-0 rounded-xl border border-slate-100 bg-slate-50/70 p-3 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="text-[11px] font-bold text-slate-500">注册机制与登录支持</div>
              <div className="flex flex-wrap gap-1">
                {onb.registerEnabled === true && (
                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                    开放注册
                  </span>
                )}
                {onb.registerEnabled === false && (
                  <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-700">暂停注册</span>
                )}
                {(hasDailyCheckin(station.dossier) || onb.checkinEnabled === true) && (
                  <span title={CHECKIN_TIP} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    可日签
                  </span>
                )}
                {onb.affEnabled && (
                  <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                    邀请返佣
                  </span>
                )}
                {onb.emailVerif && (
                  <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    需邮箱验证
                  </span>
                )}
                {onb.turnstile && (
                  <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    人机校验
                  </span>
                )}
              </div>
              {Array.isArray(onb.oauth) && onb.oauth.length > 0 && (
                <div className="text-[11px] text-slate-500">快捷登录：{onb.oauth.join(" / ")}</div>
              )}
              {gift && (
                <div className="text-[11px] text-slate-500 tnum dark:text-slate-400">
                  体验金：
                  {observed && <span title={observed.title} className={`font-mono font-semibold ${observed.textCls}`}>{observed.label}</span>}
                  {observed && declared && " · "}
                  {declared && <span title={declared.title} className={`font-mono font-medium ${declared.textCls}`}>{declared.label}</span>}
                </div>
              )}
            </div>

            {/* Col 2: Payments & Billing */}
            <div className="min-w-0 rounded-xl border border-slate-100 bg-slate-50/70 p-3 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="text-[11px] font-bold text-slate-500">支付渠道与资金政策</div>
              <div className="flex flex-wrap gap-1">
                {allPayChips.length > 0 ? (
                  allPayChips.map((p) => (
                    <span
                      key={p}
                      className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                    >
                      {p}
                    </span>
                  ))
                ) : (
                  <span className="text-[11px] text-slate-400">建议进官网充值页确认是否支持微信/支付宝</span>
                )}
                {bil.refundPolicy === "refundable" && (
                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-bold text-emerald-700">支持退款</span>
                )}
                {bil.transferEnabled && (
                  <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    支持转额度
                  </span>
                )}
              </div>
              {(effectiveMinTopupCny != null || minTopupText) && (
                <div className="text-[11px] text-slate-600 dark:text-slate-300 tnum">
                  最低起充：
                  {effectiveMinTopupCny != null
                    ? `¥${Number(effectiveMinTopupCny.toFixed(2))}`
                    : minTopupText}
                </div>
              )}
              {bil.stripeUnitPrice != null && (
                <div className="text-[11px] text-slate-500 tnum">银行卡 / Stripe 折算：¥{bil.stripeUnitPrice}/额度单位</div>
              )}
              {bil.usdtRate != null && <div className="text-[11px] text-slate-500 tnum">加密货币 USDT 汇率：{bil.usdtRate}</div>}
            </div>

            {/* Col 3: Modalities & Technical Capabilities */}
            <div className="min-w-0 rounded-xl border border-slate-100 bg-slate-50/70 p-3 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="text-[11px] font-bold text-slate-500">多模态与原生接口协议</div>
              <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 tnum">
                {mods.chat > 0 && <span>对话 {mods.chat}</span>}
                {mods.image > 0 && <span>生图 {mods.image}</span>}
                {mods.video > 0 && <span>视频 {mods.video}</span>}
                {mods.audio > 0 && <span>语音 {mods.audio}</span>}
                {mods.embedding > 0 && <span>向量 {mods.embedding}</span>}
              </div>
              <div className="flex flex-wrap gap-1">
                {cap.cacheReadCov != null && (
                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 tnum">
                    缓存读 {cap.cacheReadCov}%
                  </span>
                )}
                {cap.cacheWriteCov != null && cap.cacheWriteCov > 0 && (
                  <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 tnum">
                    缓存写 {cap.cacheWriteCov}%
                  </span>
                )}
                {cap.webPlayground && (
                  <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    网页试测
                  </span>
                )}
                {cap.responsesApi && (
                  <span
                    className="rounded bg-violet-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-violet-700 dark:bg-violet-950/60 dark:text-violet-300"
                    title="支持 OpenAI /v1/responses 新协议"
                  >
                    Responses
                  </span>
                )}
                {cap.anthropicApi && (
                  <span
                    className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                    title="支持 Anthropic /v1/messages 原生协议"
                  >
                    Claude 原生
                  </span>
                )}
                {cap.geminiApi && (
                  <span
                    className="rounded bg-sky-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-sky-700 dark:bg-sky-950/60 dark:text-sky-300"
                    title="支持 Google Gemini /v1beta 原生协议"
                  >
                    Gemini 原生
                  </span>
                )}
                {cap.corsEnabled && (
                  <span
                    className="rounded bg-teal-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                    title="允许浏览器跨域直连"
                  >
                    CORS 直连
                  </span>
                )}
                {cap.http3 && (
                  <span className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    HTTP/3
                  </span>
                )}
              </div>
            </div>

            {/* Col 4: Infra, Network/CDN/ASN/TLS */}
            <div className="min-w-0 rounded-xl border border-slate-100 bg-slate-50/70 p-3 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="text-[11px] font-bold text-slate-500">网络线路与证书底细</div>
              {(inf.cdn || inf.countryLabel || inf.asn) && (
                <div className="flex flex-wrap items-center gap-1">
                  {inf.cdn && (
                    <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                      {inf.cdn}
                    </span>
                  )}
                  {inf.countryLabel && (
                    <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {inf.countryLabel}
                    </span>
                  )}
                  {inf.asn && (
                    <span className="font-mono text-[10px] text-slate-400" title={inf.asnOrg || undefined}>
                      网络编号 {inf.asn}
                    </span>
                  )}
                </div>
              )}
              {inf.tlsIssuer && (
                <div className="truncate text-[11px] text-slate-500 tnum">
                  TLS：{inf.tlsIssuer}
                  {typeof inf.tlsDays === "number" && (
                    <span className={inf.tlsDays <= 14 ? " font-bold text-amber-600" : ""}> · 剩 {inf.tlsDays} 天</span>
                  )}
                </div>
              )}
              {inf.registrar && (
                <div className="truncate text-[11px] text-slate-600 dark:text-slate-300" title={inf.registrar}>
                  注册商：{inf.registrar}
                </div>
              )}
              {inf.expiresAt && <div className="text-[11px] text-slate-500 tnum">域名到期：{inf.expiresAt}</div>}
              {Array.isArray(inf.mirrorDomains) && inf.mirrorDomains.length > 0 && (
                <div className="truncate text-[11px] text-slate-500">备用镜像：{inf.mirrorDomains.slice(0, 3).join(", ")}</div>
              )}
              <div className="flex flex-wrap gap-2 pt-0.5 text-[11px] font-semibold">
                {station.docsUrl && !isMaskedDomain(station.docsUrl) && (
                  <a href={station.docsUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                    官方文档 ↗
                  </a>
                )}
                {(statusPage?.url || sup.statusPageUrl) && !isMaskedDomain(statusPage?.url || sup.statusPageUrl) && (
                  <a
                    href={statusPage?.url || sup.statusPageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-emerald-600 hover:underline"
                    title={statusPage?.title || "独立公开状态监控页"}
                  >
                    独立状态页 ↗
                    {statusPage?.uptime24h != null
                      ? ` (${statusPage.uptime24h}%)`
                      : statusPage?.monitorCount
                        ? ` (${statusPage.monitorCount}节点)`
                        : ""}
                  </a>
                )}
                {sup.telegramBot && <span className="text-slate-500">TG @{sup.telegramBot}</span>}
              </div>
            </div>
          </div>

          {verifList.length > 0 && (
            <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
              <div className="mb-1.5 flex items-center justify-between text-[11px]">
                <span className="font-bold text-slate-600 dark:text-slate-300">
                  多源实测与第三方监测记录（{verifList.length} 源）
                </span>
                <span className="text-slate-400">独立来源交叉印证</span>
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {verifList.slice(0, 4).map((v, idx) => {
                  const ok = v.verdict === "authentic" || v.verdict === "verified_live";
                  const bad = v.verdict === "fake" || v.verdict === "downgraded";
                  return (
                    <div
                      key={`${v.sourceName}-${idx}`}
                      className="flex items-start justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-1.5 text-[11px] dark:border-slate-800 dark:bg-slate-950/40"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              ok
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : bad
                                  ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                  : "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                            }`}
                          >
                            {verifSrcLabels[v.sourceName] || v.sourceName}
                          </span>
                          {v.uptime24h != null && (
                            <span className="font-semibold text-slate-700 dark:text-slate-200 tnum">{v.uptime24h}%</span>
                          )}
                          {v.ttftMs != null && <span className="text-slate-500 tnum">{fmtSecZh(v.ttftMs)}</span>}
                          {v.tps != null && <span className="text-slate-500 tnum">{v.tps} 字/秒</span>}
                        </div>
                        {v.summary && (
                          <div className="truncate text-slate-500 dark:text-slate-400" title={v.summary}>
                            {v.summary}
                          </div>
                        )}
                      </div>
                      {v.proofUrl && (
                        <a
                          href={v.proofUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 text-[10.5px] font-semibold text-blue-600 hover:underline"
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

          {(sup.noticeExcerpt ||
            (cluster && cluster.siblings && cluster.siblings.length > 0) ||
            (Array.isArray(sup.policyTags) && sup.policyTags.length > 0)) && (
            <div className="flex flex-col gap-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
              {Array.isArray(sup.policyTags) && sup.policyTags.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-bold text-slate-500">公告提取特征：</span>
                  {sup.policyTags.map((t: string) => (
                    <span
                      key={t}
                      className="rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                    >
                      {t}
                    </span>
                  ))}
                </div>
              )}
              {sup.noticeExcerpt && (
                <p className="break-words rounded-lg bg-slate-50 px-3 py-2 text-[11.5px] leading-relaxed text-slate-600 dark:bg-slate-950/50 dark:text-slate-300">
                  <strong className="text-slate-800 dark:text-slate-100">站内公开公告：</strong>
                  {sup.noticeExcerpt}
                </p>
              )}
              {cluster && cluster.siblings && cluster.siblings.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="font-bold text-indigo-700 dark:text-indigo-300">同源运营关联站：</span>
                  {cluster.siblings.slice(0, 6).map((sib) =>
                    isMaskedDomain(sib) ? (
                      <span
                        key={sib}
                        className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                      >
                        {sib}
                      </span>
                    ) : (
                      <Link
                        key={sib}
                        href={`/s/${encodeURIComponent(sib)}`}
                        className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-indigo-700 hover:underline dark:bg-indigo-950/60 dark:text-indigo-300"
                      >
                        {sib}
                      </Link>
                    ),
                  )}
                </div>
              )}
            </div>
          )}
            </section>
          </div>
        )}

        {/* Tab 4: History Charts, Peer Matrix, Steady Alternatives & Reviews */}
        {tab === "history" && (
          <div className="space-y-5 p-4 sm:p-5">
      {/* Calm Non-Blocking Steady Alternatives Reference Card (1 Self-Operated + 1 Top Organic Third-Party) */}
      {showSteadyAlternatives && (
        <section className="min-w-0 overflow-hidden rounded-xl border border-amber-200/85 bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-amber-900/60 dark:bg-slate-900">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-md bg-amber-100/90 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:bg-amber-950/70 dark:text-amber-200">
                  <Scale className="h-3 w-3" />
                  稳健对照参考卡
                </span>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  生产流量对照参考（1 个自营推荐位 + 1 个自然高稳推荐）
                </h2>
              </div>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                当前站点{steadyReasonParts.join("、")}。您仍可自由访问或小额测试该站；以下提供同源监控近 30 天高稳对照，供生产选型客观对比。
              </p>
            </div>
            <Link
              href="/?scene=production"
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-emerald-700 dark:hover:text-emerald-300"
            >
              <span>查看生产稳态全榜 →</span>
            </Link>
          </div>

          {steadyAlternatives.length > 0 && (
            <div className="mt-3.5 grid grid-cols-1 gap-3 md:grid-cols-2 tnum">
              {(["self", "organic"] as const).map((col) => {
                const colItems = (steadyAlternatives as SteadyAlternative[])
                  .filter((a) => Boolean(a.isSelfOpPlacement ?? a.isSelfOperated) === (col === "self"))
                  .slice(0, 1);
                return (
                  <div key={col} className="min-w-0 space-y-1.5">
                    <div className="text-[11.5px] font-bold text-slate-700 dark:text-slate-200">
                      {col === "self"
                        ? "自营推荐位（平台自营站点的固定展示位，不是自然排名）"
                        : "自然高稳推荐（按公开指标自然排序）"}
                    </div>
                    {colItems.length === 0 && (
                      <p className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-[11.5px] text-slate-400 dark:border-slate-800">
                        暂无可展示的{col === "self" ? "自营推荐位" : "自然高稳站点"}
                      </p>
                    )}
                    {colItems.map((alt) => {
                const altHref = `/s/${encodeURIComponent(alt.siteToken || alt.domain)}`;
                const altSelfProfile = resolveSelfOpProfile(alt.domain);
                const altSelfUrl = altSelfProfile
                  ? buildSelfOpUrl(`https://${altSelfProfile.canonicalDomain}/`, "steady_alt_card", {
                      content: altSelfProfile.canonicalDomain,
                    })
                  : null;
                return (
                  <div
                    key={alt.siteToken || alt.domain}
                    className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-slate-200/85 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-950/60"
                  >
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <Link
                            href={altHref}
                            className="truncate text-sm font-bold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                          >
                            {alt.name}
                          </Link>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                              alt.isSelfOpPlacement ?? alt.isSelfOperated
                                ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800"
                                : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800"
                            }`}
                          >
                            {alt.isSelfOpPlacement ?? alt.isSelfOperated ? "自营推荐位" : "自然高稳推荐"}
                          </span>
                          {alt.supportsInvoice && (
                            <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10.5px] font-medium text-teal-700 ring-1 ring-teal-200/75 dark:bg-teal-950/60 dark:text-teal-300">
                              可开票
                            </span>
                          )}
                        </div>
                        <ScoreRingGauge score={alt.score} />
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-slate-400">{alt.domain}</div>

                      <div className="mt-2.5 grid grid-cols-3 gap-2 rounded-lg bg-slate-50/85 px-2.5 py-2 text-[11.5px] dark:bg-slate-900/70">
                        <div className="min-w-0">
                          <div className="text-[10.5px] text-slate-400">30 天抓价可达</div>
                          <div className="font-bold text-emerald-700 dark:text-emerald-400">
                            {alt.uptime30d != null
                              ? `${alt.uptime30d >= 99.95 ? "100" : Number(alt.uptime30d.toFixed(1))}%`
                              : "—"}
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-[10.5px] text-slate-400">抓价响应</div>
                          <div className="font-bold text-slate-800 dark:text-slate-100">
                            {alt.medianMs ? <LatencyBadge medianMs={alt.medianMs} muted /> : "—"}
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-[10.5px] text-slate-400">参考月估</div>
                          <div className="font-bold text-slate-900 dark:text-white">
                            {alt.monthlyCny != null ? `${fmtMoney(alt.monthlyCny)}/月` : "按量公开价"}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="text-slate-400 truncate">
                        {alt.modelSlug ? `参考模型：${alt.modelSlug}` : `核验级别：${alt.verifLevel}`}
                      </span>
                      <div className="flex shrink-0 items-center gap-2">
                        {altSelfUrl && altSelfProfile && (
                          <a
                            href={altSelfUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-0.5 font-semibold text-blue-700 transition-colors hover:bg-blue-600 hover:text-white dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-600 dark:hover:text-white"
                          >
                            <span>直达官网</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        <Link
                          href={altHref}
                          className="shrink-0 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                        >
                          查看完整档案 →
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
            {historyQ.isLoading && <div className="py-8 text-center text-xs text-slate-400">加载历史走势与同行对比…</div>}
            {historyQ.data && (
              <>
                <SiteHistoryCharts history={historyQ.data} />

                <div>
                  <V3SectionHeader title="同级别同行横向对比" />
                  {/* Mobile Peer Cards (< sm) */}
                  <div className="mt-2 space-y-2 sm:hidden tnum">
                    {historyQ.data.peers.map((p) => {
                      const pToken =
                        "siteToken" in p && typeof p.siteToken === "string" ? p.siteToken : undefined;
                      const pHref = `/s/${encodeURIComponent(pToken || p.domain)}`;
                      return (
                        <div
                          key={`m-${pToken || p.domain}`}
                          className="rounded-xl border border-slate-200/85 bg-slate-50/50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/50"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <Link href={pHref} className="font-bold text-blue-600 hover:underline break-words">
                                {p.name}
                              </Link>
                              <div className="truncate font-mono text-[11px] text-slate-400">{p.domain}</div>
                            </div>
                            <ScoreRingGauge score={p.score} />
                          </div>
                          <div className="mt-2 grid grid-cols-3 gap-2 rounded-lg bg-white px-2.5 py-1.5 text-[11px] dark:bg-slate-900">
                            <div className="min-w-0">
                              <div className="text-[10px] text-slate-400">相对官网价</div>
                              <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                                <ReferencePrice pct={p.off_pct} />
                              </div>
                            </div>
                            <div className="min-w-0">
                              <div className="text-[10px] text-slate-400">30 天在线</div>
                              <div className="font-semibold text-emerald-700 dark:text-emerald-400 truncate">
                                {p.uptime_30d != null ? `${Math.round(p.uptime_30d)}%` : "—"}
                                {p.median_ms ? ` · ${fmtSecZh(p.median_ms)}` : ""}
                              </div>
                            </div>
                            <div className="min-w-0">
                              <div className="text-[10px] text-slate-400">资历 / 热度</div>
                              <div className="font-medium text-slate-500 truncate">
                                {fmtAgeShort(p.domain_age_days)}
                                {p.traffic_rank ? ` · ${fmtRank(p.traffic_rank)}` : ""}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop Peer Table (>= sm) */}
                  <div className="mt-2 hidden sm:block overflow-x-auto">
                    <table className="w-full text-left text-xs tnum">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                          <th className="py-2 pr-3">站点</th>
                          <th className="px-3 py-2">综合分</th>
                          <th className="px-3 py-2">相对官网价</th>
                          <th className="px-3 py-2">近 30 天在线</th>
                          <th className="px-3 py-2">资历 / 热度</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {historyQ.data.peers.map((p) => {
                          const pToken =
                            "siteToken" in p && typeof p.siteToken === "string" ? p.siteToken : undefined;
                          const pHref = `/s/${encodeURIComponent(pToken || p.domain)}`;
                          return (
                            <tr key={pToken || p.domain}>
                              <td className="py-2.5 pr-3 font-semibold">
                                <Link href={pHref} className="text-blue-600 hover:underline">
                                  {p.name}
                                </Link>
                                <span className="ml-1.5 font-mono text-[11px] text-slate-400">{p.domain}</span>
                              </td>
                              <td className="px-3 py-2.5 font-bold">
                                <ScoreRingGauge score={p.score} />
                              </td>
                              <td className="px-3 py-2.5"><ReferencePrice pct={p.off_pct} /></td>
                              <td className="px-3 py-2.5 text-emerald-700 dark:text-emerald-400">
                                {p.uptime_30d != null ? `${Math.round(p.uptime_30d)}%` : "—"}
                                {p.median_ms ? ` · ${fmtSecZh(p.median_ms)}` : ""}
                              </td>
                              <td className="px-3 py-2.5 text-slate-500 dark:text-slate-400">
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
              </>
            )}
            <div className="border-t border-slate-100 pt-5 dark:border-slate-800">
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="min-w-0 space-y-3">
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
                  <MessageSquare className="h-4 w-4 text-blue-600" /> 发布我的真实使用评价
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  站内用户评价（当前 {reviewSummary.count} 条）独立于系统综合口碑分（{reputationScore ?? "—"}/100），实时写入数据库公开展示。
                </p>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!authToken) {
                    appStore.openAuthGate("免费登录后即可发布你的真实使用评价", "register");
                    return;
                  }
                  if (comment.trim().length >= 4) reviewMut.mutate();
                }}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5 dark:border-slate-800 dark:bg-slate-950"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setRating(n)}
                        className={`p-0.5 ${n <= rating ? "text-amber-500" : "text-slate-300 dark:text-slate-700"}`}
                      >
                        <Star className="h-4 w-4 fill-current" />
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={authorLabel}
                    onChange={(e) => setAuthorLabel(e.target.value)}
                    placeholder="昵称（可选）"
                    className="min-h-[36px] sm:min-h-0 w-full sm:w-36 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
                <textarea
                  rows={3}
                  required
                  minLength={4}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="说说你用这家站点的真实体验：稳不稳、掉不掉线、客服响应快不快…"
                  className="w-full rounded-lg border border-slate-200 bg-white p-2.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400">最少 4 个字，提交后立即生效</span>
                  <button
                    type="submit"
                    disabled={reviewMut.isPending || comment.trim().length < 4}
                    className="min-h-[36px] sm:min-h-0 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {reviewMut.isPending ? "提交中…" : "发布评价"}
                  </button>
                </div>
              </form>
            </div>

            <div className="min-w-0 space-y-2.5">
              <h3 className="text-sm font-bold">站内用户评价列表（{reviewSummary.count} 条）</h3>
              {reviewsQ.data?.reviews.map((rv) => (
                <div key={rv.id} className="rounded-xl border border-slate-100 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-950">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold truncate">{rv.authorLabel}</span>
                    <span className="shrink-0 text-amber-500">{"★".repeat(rv.rating)}</span>
                  </div>
                  <p className="mt-1 break-words text-slate-600 dark:text-slate-300">{rv.comment}</p>
                  <div className="mt-1 text-[10.5px] text-slate-400">{formatRelativeTime(rv.createdAt)}</div>
                </div>
              ))}
              {reviewsQ.data && reviewsQ.data.reviews.length === 0 && (
                <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-400 dark:border-slate-800">
                  暂缺站内用户评价（0 条），欢迎分享你的真实使用体验。
                </div>
              )}
            </div>
          </div>
            </div>
          </div>
        )}
      </div></V3WorkspaceFrame>
      {/* Clean Bottom Strip when station does not support enterprise invoicing */}
      {!supportsInvoice && (
        <section className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-2 dark:border-slate-800">
          <div className="flex items-start gap-2.5 min-w-0">
            <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 ring-1 ring-indigo-200/80 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800">
              <Building2 className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                1–20 人研发团队 / 工作室需要统一账单与增值税专票？
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                当前站点暂未登记增值税开票支持。有团队统一账单与开票需求时，可查看自营通道实时报价并对接对公方案。
              </p>
            </div>
          </div>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center shrink-0">
            <Link
              href="/api#team-billing"
              className="inline-flex min-h-[38px] sm:min-h-0 items-center justify-center gap-1 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-indigo-700"
            >
              自营 API：团队对公与开票 →
            </Link>
            <button
              type="button"
              onClick={() => appStore.openInquiryModal("enterprise", `site-no-invoice:${effectiveDomain}`)}
              className="inline-flex min-h-[38px] sm:min-h-0 items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-white px-3 py-2 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-50 dark:border-indigo-800 dark:bg-slate-900 dark:text-indigo-300 dark:hover:bg-indigo-950/60"
            >
              <Building2 className="h-3.5 w-3.5 shrink-0" />
              预约开票对接
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
