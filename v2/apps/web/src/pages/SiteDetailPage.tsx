import { useEffect, useRef, useState } from "react";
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
  KeyRound,
  MessageSquare,
  Scale,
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
import { getUnifiedRating } from "../components/StationIdentity";
import {
  CHECKIN_TIP,
  fmtSiteWeekTokens,
  fmtTokenShort,
  hasDailyCheckin,
  signupBonusFacts,
  SITE_WEEK_TOKENS_TIP,
} from "../components/StationZeroOpenDossier";
import { V3PageHeader, V3SectionHeader, V3SegmentedControl } from "../components/V3Primitives";
import {
  ScoreRingGauge,
  SevenDimSparkBars,
  LatencyBadge,
  OfficialPriceScaleBar,
  HeartbeatBarChart,
} from "../components/MarketDataVisuals";
import { formatRateUpdatedShort, isRateGuarded } from "../components/PriceDisplay";
import { PaymentMethodBadges } from "../components/PaymentMethodIcons";
import {
  classifyModelVendor,
  getVendorMeta,
  isQuoteRowFree,
  SiteModelPlazaSection,
  type SiteQuoteRow,
} from "../components/SiteModelPlazaSection";

type SectionId = "sec-quotes" | "sec-dossier" | "sec-evidence" | "sec-changes" | "sec-reviews";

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

const NO_INVITE_CLAUSE_RE = /(?:无需邀请码|不需要邀请码|免邀请码|非邀请制|不限邀请码)/i;
const SKIP_REQUIRED_INVITE_RE =
  /(?:非邀请制|不限邀请码|无需邀请码|不需要邀请码|免邀请码|取消邀请|谨防|诈骗|请勿购买)/i;
const REQUIRED_INVITE_CLAUSE_RE =
  /(?:仅限邀请|仅邀请制|邀请制|凭邀请码注册|需(?:要)?邀请码注册|必填邀请码|无邀请码无法|获取(?:注册)?邀请码|暂仅开放邀请|使用邀请码注册(?!.{0,10}(?:送|赠|领|返|得|立送)))/i;
const SKIP_INVITE_REWARD_RE =
  /(?:无返利|没有邀请|没有返利|禁止推广|禁止邀请|暂停|关闭|停止|暂不开放|暂不支持|不再|请勿相信|谨防|诈骗|暂无邀请)/i;
const OPTIONAL_INVITE_REWARD_RE =
  /(?:邀请好友|邀请链接|(?:使用|填(?:写)?)邀请码(?:注册)?.{0,10}(?:送|赠|领|返|得|立送)|邀请.{0,6}(?:返利|返现|有礼|奖励))/i;

function parseNoticeInviteSignals(notice: string): {
  explicitNoInvite: boolean;
  requiredByNotice: boolean;
  optionalReward: boolean;
} {
  const clean = notice.trim();
  if (!clean) return { explicitNoInvite: false, requiredByNotice: false, optionalReward: false };
  const clauses = clean
    .split(/[。！？!?\n；;，,]+/)
    .map((c) => c.trim())
    .filter(Boolean);
  let explicitNoInvite = false;
  let requiredByNotice = false;
  let optionalReward = false;
  for (const clause of clauses) {
    if (NO_INVITE_CLAUSE_RE.test(clause)) {
      explicitNoInvite = true;
    }
    if (!SKIP_REQUIRED_INVITE_RE.test(clause) && REQUIRED_INVITE_CLAUSE_RE.test(clause)) {
      requiredByNotice = true;
    }
    if (!SKIP_INVITE_REWARD_RE.test(clause) && OPTIONAL_INVITE_REWARD_RE.test(clause)) {
      optionalReward = true;
    }
  }
  return { explicitNoInvite, requiredByNotice, optionalReward };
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
  const urlQParam = (searchQs.get("q") || "").trim();
  const refParam = (searchQs.get("ref") || "").trim().toLowerCase();
  const viewParam = (searchQs.get("view") || "").trim().toLowerCase();
  const isBadgeDossierMode = refParam === "badge" || viewParam === "dossier";
  const decodedParam = decodeURIComponent(params.domain || "").trim();
  const rawParam = decodedParam.startsWith("rp_") ? decodedParam : decodedParam.toLowerCase();
  const { compare, siteTokenMap, authToken, authUnlocked, authUser, vaultOwner, vault, companionExtVersion } =
    useAppStore();
  const qc = useQueryClient();

  const [activeSection, setActiveSection] = useState<SectionId>("sec-quotes");
  const [setupClientTab, setSetupClientTab] = useState<"gui" | "cli">("gui");
  const [selectedGroupName, setSelectedGroupName] = useState<string | null>(urlGroupParam || null);
  const [techDetailsOpen, setTechDetailsOpen] = useState(false);
  const [baseQuotesSnapshot, setBaseQuotesSnapshot] = useState<{
    domain: string;
    rows: SiteQuoteRow[];
  } | null>(null);
  const [perfModelsExpanded, setPerfModelsExpanded] = useState(false);
  const [verifsExpanded, setVerifsExpanded] = useState(false);
  const [qSearch, setQSearch] = useState(urlQParam);
  const [qLane, setQLane] = useState("all");
  const [quoteChannels, setQuoteChannels] = useState<ChannelTagId[]>([]);
  const [qPage, setQPage] = useState(1);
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
    setActiveSection("sec-quotes");
    setSelectedGroupName(urlGroupParam || null);
    setTechDetailsOpen(false);
    setBaseQuotesSnapshot(null);
    setPerfModelsExpanded(false);
    setVerifsExpanded(false);
    setQSearch(urlQParam);
    setQLane("all");
    setQuoteChannels([]);
    setQPage(1);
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
  }, [rawParam, stationToken, urlGroupParam, urlQParam]);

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
    const ids: SectionId[] = ["sec-quotes", "sec-dossier", "sec-evidence", "sec-changes", "sec-reviews"];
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

  // Snapshot unfiltered page-1 quotes scoped by rawParam so the top overview quick table never leaks across stations
  useEffect(() => {
    if (
      quotesQ.data?.rows &&
      !selectedGroupName &&
      !qSearch.trim() &&
      qLane === "all" &&
      quoteChannels.length === 0 &&
      qPage === 1
    ) {
      setBaseQuotesSnapshot({ domain: rawParam, rows: quotesQ.data.rows });
    }
  }, [quotesQ.data?.rows, rawParam, selectedGroupName, qSearch, qLane, quoteChannels.length, qPage]);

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
    const ok = await copyTextStrict(buildEndpointSnippet(targetBase, mode));
    if (!ok) return;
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
  const { observed, declared } = signupBonusFacts(station.dossier?.signupBonus, legacyDeclaredUsd);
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
  const rawNoticeForClues =
    (dossierExtra?.fullNotice || "").trim() ||
    (station.dossier?.noticeExcerpt || "").trim() ||
    (typeof sup.noticeExcerpt === "string" ? sup.noticeExcerpt.trim() : "");
  const noticeInviteSignals = parseNoticeInviteSignals(rawNoticeForClues);
  const requiresInviteCode = Boolean(
    onb.inviteOnly === true ||
      onb.inviteRequired === true ||
      allLoginMethods.includes("邀请码") ||
      noticeInviteSignals.requiredByNotice,
  );
  const hasOptionalInviteReward = Boolean(!requiresInviteCode && noticeInviteSignals.optionalReward);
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
    const ok = await copyTextStrict(modelIdText);
    if (!ok) return;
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

  // Compact inline notes for expanded Model Plaza cards (zero nested boxes)
  const renderCardDetailNotes = (r: SiteQuoteRow) => {
    const perf = getModelPerf(r.model_slug, r.canonical);
    const { spots: rowSpots, verifs: rowVerifs } = getModelEvidence(r.model_slug, r.canonical);
    if (!perf && rowSpots.length === 0 && rowVerifs.length === 0) return null;
    return (
      <div className="space-y-1 border-t border-slate-100 pt-1.5 text-[10.5px] dark:border-slate-800">
        {perf && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600 dark:text-slate-300">
            <span className="font-semibold text-slate-700 dark:text-slate-200">24h 实况：</span>
            {perf.sr != null && (
              <span
                className={
                  perf.sr >= 90
                    ? "font-semibold text-emerald-700 dark:text-emerald-400"
                    : "font-semibold text-amber-700 dark:text-amber-300"
                }
              >
                成功率 {Math.round(perf.sr * 10) / 10}%
              </span>
            )}
            {perf.ttftSec != null && <span>首字 {perf.ttftSec}s</span>}
            {perf.tps != null && <span>{perf.tps} t/s</span>}
          </div>
        )}
        {rowSpots.slice(0, 1).map((s, si) => {
          const ok = s.ok === 0 ? false : s.passed === 1 || (s.ok === 1 && s.passed !== 0);
          return (
            <div key={`cs-${si}`} className="text-slate-500 dark:text-slate-400">
              <span className={ok ? "font-semibold text-emerald-700 dark:text-emerald-400" : "font-semibold text-rose-600"}>
                Key 实测{ok ? "通过" : "异常"}
              </span>
              {s.iq_score != null ? ` · IQ ${s.iq_score}` : ""}
              {s.ttft_ms != null ? ` · ${s.ttft_ms}ms` : ""}
            </div>
          );
        })}
        {rowVerifs.slice(0, 1).map((v, vi) => {
          const vm = VERIF_VERDICT_ZH[(v.verdict || "").toLowerCase()];
          return (
            <div key={`cv-${vi}`} className="truncate text-slate-500 dark:text-slate-400">
              {VERIF_SRC_LABELS[v.sourceName] || v.sourceName} · {vm?.label || v.verdict}
              {v.iqPassed != null && v.iqTotal != null ? ` · IQ ${v.iqPassed}/${v.iqTotal}` : ""}
            </div>
          );
        })}
      </div>
    );
  };

  // Unified plain-Chinese verification verdict (shared by Overview Cell 4 & #sec-dossier)
  const vl = verificationLayers;
  const vlVetoList = (vl?.vetoReasons ?? []).map((x) => x.trim()).filter(Boolean);
  const allRiskNotes = Array.from(new Set([...vlVetoList, ...probeFails]));
  const hasDossierRisk = Boolean(
    vlVetoList.length > 0 ||
      vl?.deliveryVerdict === "veto_rejected" ||
      isWarn ||
      hasAnyProbeFail,
  );
  const hasMeasuredVerif = Boolean(
    vl?.layers?.t2?.done || vl?.layers?.t3?.done || station.verifLevel === "L2+",
  );
  const hasBackendVerif = Boolean(vl?.layers?.t1?.done || verifiedCount > 0);

  const verificationSummary = hasDossierRisk
    ? {
        kpiLabel: "发现风险项",
        badgeLabel: "存在风险项",
        headline: "实测发现异常，建议核对风险提示后再决定是否充值",
        kpiCls: "text-rose-700 dark:text-rose-400",
        dotCls: "bg-rose-500",
        badgeCls:
          "border-rose-200/90 bg-rose-50/90 text-rose-700 dark:border-rose-800/75 dark:bg-rose-950/60 dark:text-rose-300",
      }
    : hasMeasuredVerif
      ? {
          kpiLabel: "已完成实测验真",
          badgeLabel: "已实测真伪",
          headline: "已完成真实模型调用验真，核心指标详见下方核实项",
          kpiCls: "text-emerald-700 dark:text-emerald-400",
          dotCls: "bg-emerald-500",
          badgeCls:
            "border-emerald-200/85 bg-emerald-50/85 text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/60 dark:text-emerald-300",
        }
      : hasBackendVerif
        ? {
            kpiLabel: "公开与后台已核 · 待测真伪",
            badgeLabel: "报价与后台已核",
            headline: "已核实公开报价、稳定性与开户信息，暂未做模型真伪实测",
            kpiCls: "text-blue-700 dark:text-blue-300",
            dotCls: "bg-blue-500",
            badgeCls:
              "border-blue-200/85 bg-blue-50/85 text-blue-700 dark:border-blue-800/75 dark:bg-blue-950/60 dark:text-blue-300",
          }
        : {
            kpiLabel: "仅公开报价",
            badgeLabel: "公开基线监测",
            headline: "当前仅完成公开报价与在线监测，建议先小额或用免费额度试跑",
            kpiCls: "text-slate-700 dark:text-slate-200",
            dotCls: "bg-slate-400",
            badgeCls:
              "border-slate-200/85 bg-slate-50/85 text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300",
          };

  // Top Overview: 1-line hero subtitle (zero duplication with KPI strip)
  const heroSubtitleParts = [
    ageText,
    rankText ? `全球 ${rankText}` : "",
    station.modelCount > 0 ? `公开 ${station.modelCount} 款` : "",
    verifiedCount > 0 ? `实测可调 ${verifiedCount} 款` : "",
    `更新 ${formatRelativeTime(station.fetchedAt)}`,
  ].filter(Boolean);

  // Verdict Cell 1: Stability & latency
  const kpiUptimeHint = peakValid
    ? `晚20-24点 ${fmtRateCompact(tod!.peakRate!)}%${
        tod!.peakMedianMs
          ? ` · ${Math.round(tod!.peakMedianMs)}ms`
          : station.medianMs
            ? ` · ${Math.round(station.medianMs)}ms`
            : ""
      }`
    : station.medianMs
      ? `中位 ${Math.round(station.medianMs)}ms${station.p90Ms ? ` · P90 ${Math.round(station.p90Ms)}ms` : ""}`
      : statusPageUptime24h != null
        ? `状态页 24h ${fmtRateCompact(statusPageUptime24h)}%`
        : totalChecks > 0
          ? `近7天 ${okChecks}/${totalChecks} 次`
          : "巡检持续采样中";
  const kpiLatencyExtra =
    peakValid && station.p90Ms != null && Number.isFinite(station.p90Ms) && station.p90Ms > 0
      ? `P90 ${Math.round(station.p90Ms)}ms`
      : null;

  // Verdict Cell 2: Price fold, exchange rate & min topup
  const kpiPriceHint =
    [
      station.topupPrice != null && Number.isFinite(station.topupPrice) && station.topupPrice > 0
        ? `¥${Number(station.topupPrice.toFixed(2))} = $1 (${rateConfirmed ? "已核实" : "未核实"})`
        : "",
      effectiveMinTopupCny != null
        ? `最低 ¥${Number(effectiveMinTopupCny.toFixed(2))} 起充`
        : minTopupText
          ? `最低 ${minTopupText} 起充`
          : "",
    ]
      .filter(Boolean)
      .join(" · ") || "充值门槛以官网为准";

  // Verdict Cell 3: Onboarding bonus + registration/invite + payment icons
  const kpiOnboardingPrimary = (() => {
    if (observedBonusUsd != null) {
      return (
        <span className="text-emerald-700 dark:text-emerald-300">
          注册即送 ${usdCreditFmt.format(observedBonusUsd)}
        </span>
      );
    }
    if (declaredBonusUsd != null) {
      return (
        <span className="text-amber-700 dark:text-amber-300">
          标称送 ${usdCreditFmt.format(declaredBonusUsd)}
        </span>
      );
    }
    if (station.hasFree) {
      return <span className="text-sky-700 dark:text-sky-300">含免费模型可试</span>;
    }
    if (effectiveMinTopupCny != null) {
      return (
        <span
          className={
            effectiveMinTopupCny <= 10
              ? "text-emerald-700 dark:text-emerald-300"
              : effectiveMinTopupCny >= 50
                ? "text-amber-700 dark:text-amber-300"
                : "text-slate-900 dark:text-white"
          }
        >
          起充 ¥{Number(effectiveMinTopupCny.toFixed(2))}
        </span>
      );
    }
    if (noticeMentionsBonus) {
      return <span className="text-[14px] text-slate-700 dark:text-slate-200">活动见下方公告</span>;
    }
    return <span className="text-[14px] text-slate-400">以官网充值页为准</span>;
  })();

  const registrationStatusBadge =
    effectiveRegistrationEnabled === false
      ? { text: "暂停注册", cls: "font-medium text-rose-600 dark:text-rose-400" }
      : requiresInviteCode
        ? { text: "需邀请码", cls: "font-medium text-amber-700 dark:text-amber-300" }
        : effectiveEmailVerify === true
          ? {
              text:
                effectiveRegistrationEnabled === true || noticeInviteSignals.explicitNoInvite
                  ? "无需邀请码 · 需邮箱验证"
                  : "需邮箱验证",
              cls: "text-slate-500 dark:text-slate-400",
            }
          : effectiveRegistrationEnabled === true || noticeInviteSignals.explicitNoInvite
            ? { text: "无需邀请码", cls: "text-emerald-700 dark:text-emerald-400" }
            : displayLoginMethods.length > 0
              ? { text: displayLoginMethods.slice(0, 2).join(" / "), cls: "text-slate-500 dark:text-slate-400" }
              : { text: "见下方开户须知", cls: "text-slate-400 dark:text-slate-500" };

  // Verdict Cell 4: Verification status subline
  const kpiVerifHint =
    verifiedCount > 0
      ? `实测可调 ${verifiedCount} / ${station.modelCount} 款`
      : station.modelCount > 0
        ? `公开 ${station.modelCount} 款 · 查看核实项 ↓`
        : "点击查看核实清单 ↓";

  // Top Overview Quick-Lookup Flagship Models (up to 6, deduplicated by model_slug)
  interface QuickFlagshipRow {
    modelSlug: string;
    canonical: string;
    copyModelId: string;
    family?: string | null;
    groupName: string;
    groupRatio: number | null;
    inputCny: number | null;
    outputCny: number | null;
    cacheCny: number | null;
    isFree: boolean;
  }

  const quickFlagshipModels: QuickFlagshipRow[] = (() => {
    const PRIMARY_SLUGS = [
      "claude-sonnet-5-5",
      "claude-opus-5-5",
      "gpt-6.1-sol",
      "gpt-6-astra",
      "deepseek-v4.1-flash",
      "gemini-4-carbon",
      "deepseek-v3.2",
      "claude-haiku-5-5",
    ];
    const SECONDARY_PATTERNS = [
      "claude-sonnet-4",
      "claude-opus-4",
      "claude-3-7-sonnet",
      "claude-3-5-sonnet",
      "gpt-5",
      "gpt-4o",
      "o3",
      "deepseek-r1",
      "deepseek-v3",
      "deepseek-chat",
      "gemini-2.5-pro",
      "gemini-2.5-flash",
    ];
    const groupRatioMap = new Map<string, number>();
    for (const g of station.groups) {
      groupRatioMap.set(g.name.trim().toLowerCase(), g.ratio);
    }

    const bySlug = new Map<string, { row: QuickFlagshipRow; lane: string; isAnomaly: boolean }>();
    const matchedBaseRows = baseQuotesSnapshot?.domain === rawParam ? baseQuotesSnapshot.rows : [];
    const sourceRows = matchedBaseRows.length > 0 ? matchedBaseRows : (quotesQ.data?.rows ?? []);

    const maybeInsert = (candidate: QuickFlagshipRow, lane: string, isAnomaly: boolean) => {
      const key = candidate.modelSlug.trim().toLowerCase();
      if (!key) return;
      const existing = bySlug.get(key);
      if (!existing) {
        bySlug.set(key, { row: candidate, lane, isAnomaly });
        return;
      }
      const curDef = existing.row.groupName.trim().toLowerCase() === "default";
      const nextDef = candidate.groupName.trim().toLowerCase() === "default";
      if (nextDef && !curDef) {
        bySlug.set(key, { row: candidate, lane, isAnomaly });
        return;
      }
      if (curDef === nextDef) {
        const curStd = existing.lane !== "caveat";
        const nextStd = lane !== "caveat";
        if (nextStd && !curStd) {
          bySlug.set(key, { row: candidate, lane, isAnomaly });
          return;
        }
        if (
          curStd === nextStd &&
          (candidate.inputCny ?? Infinity) < (existing.row.inputCny ?? Infinity)
        ) {
          bySlug.set(key, { row: candidate, lane, isAnomaly });
        }
      }
    };

    for (const r of sourceRows) {
      if (r.kind !== "token") continue;
      const rawModel = r.raw_model_name || r.rawModelName || null;
      maybeInsert(
        {
          modelSlug: r.model_slug,
          canonical: r.canonical,
          copyModelId: rawModel || r.canonical,
          family: r.family,
          groupName: r.group_name || "default",
          groupRatio: r.group_ratio > 0 ? r.group_ratio : (groupRatioMap.get((r.group_name || "default").trim().toLowerCase()) ?? null),
          inputCny: r.input_cny,
          outputCny: r.output_cny,
          cacheCny: r.cache_cny,
          isFree: isQuoteRowFree(r),
        },
        r.lane,
        r.is_anomaly === 1,
      );
    }

    for (const fq of flagshipQuotes) {
      const rawModel =
        "rawModelName" in fq && typeof (fq as Record<string, unknown>).rawModelName === "string"
          ? String((fq as Record<string, unknown>).rawModelName)
          : null;
      const isFree = fq.inputCny === 0 && (fq.outputCny == null || fq.outputCny === 0);
      maybeInsert(
        {
          modelSlug: fq.modelSlug,
          canonical: fq.canonical,
          copyModelId: rawModel || fq.canonical,
          family: null,
          groupName: fq.groupName || "default",
          groupRatio: groupRatioMap.get((fq.groupName || "default").trim().toLowerCase()) ?? null,
          inputCny: fq.inputCny,
          outputCny: fq.outputCny,
          cacheCny: fq.cacheCny,
          isFree,
        },
        "standard",
        false,
      );
    }

    const priorityScore = (slug: string, canonical: string): number => {
      const s = slug.trim().toLowerCase();
      const c = canonical.trim().toLowerCase();
      const exactIdx = PRIMARY_SLUGS.findIndex((p) => s === p || c === p);
      if (exactIdx >= 0) return exactIdx;
      const partialIdx = PRIMARY_SLUGS.findIndex((p) => s.includes(p) || c.includes(p));
      if (partialIdx >= 0) return 20 + partialIdx;
      const secIdx = SECONDARY_PATTERNS.findIndex((p) => s === p || c === p || s.includes(p) || c.includes(p));
      if (secIdx >= 0) return 50 + secIdx;
      return 200;
    };

    return Array.from(bySlug.values())
      .filter((item) => !item.isAnomaly && (item.row.inputCny != null || item.row.outputCny != null || item.row.isFree))
      .sort((a, b) => {
        const pa = priorityScore(a.row.modelSlug, a.row.canonical);
        const pb = priorityScore(b.row.modelSlug, b.row.canonical);
        if (pa !== pb) return pa - pb;
        const aDef = a.row.groupName.trim().toLowerCase() === "default" ? 0 : 1;
        const bDef = b.row.groupName.trim().toLowerCase() === "default" ? 0 : 1;
        if (aDef !== bDef) return aDef - bDef;
        return (a.row.inputCny ?? Infinity) - (b.row.inputCny ?? Infinity);
      })
      .slice(0, 6)
      .map((item) => item.row);
  })();

  // Plain-Chinese verified facts & unmeasured checklist for #sec-dossier
  const vlMetrics = vl?.metrics;
  const verifiedFacts: string[] = [];
  if (station.uptime30d != null) {
    verifiedFacts.push(
      `近 30 天在线率 ${Math.round(station.uptime30d)}%${
        peakValid ? `，晚高峰 20–24 点可达 ${fmtRateCompact(tod!.peakRate!)}%` : ""
      }`,
    );
  } else if (peakValid) {
    verifiedFacts.push(`晚高峰 20–24 点可达率 ${fmtRateCompact(tod!.peakRate!)}%`);
  }
  if (
    effectiveMinTopupCny != null ||
    (rateConfirmed && station.topupPrice != null && Number.isFinite(station.topupPrice) && station.topupPrice > 0)
  ) {
    const parts: string[] = [];
    if (effectiveMinTopupCny != null) {
      parts.push(`最低 ¥${Number(effectiveMinTopupCny.toFixed(2))} 起充`);
    }
    if (rateConfirmed && station.topupPrice != null && Number.isFinite(station.topupPrice) && station.topupPrice > 0) {
      parts.push(`充值汇率 ¥${Number(station.topupPrice.toFixed(2))} = $1（已核实）`);
    }
    if (parts.length > 0) verifiedFacts.push(parts.join("，"));
  }
  if (observedBonusUsd != null) {
    verifiedFacts.push(
      `新号注册实测送 $${usdCreditFmt.format(observedBonusUsd)} 体验金${hasCheckin ? "，支持每日签到" : ""}`,
    );
  } else if (station.hasFree) {
    verifiedFacts.push(`含免费模型可 0 元试用${hasCheckin ? "，支持每日签到" : ""}`);
  } else if (hasCheckin) {
    verifiedFacts.push("支持每日签到领取额度");
  }
  if (verifiedCount > 0) {
    verifiedFacts.push(
      `后台 Key 实测可调用 ${verifiedCount} 款模型${protocolList ? `（含 ${protocolList}）` : ""}`,
    );
  }
  if (vlMetrics?.antiDowngradeStatus === "pass") {
    verifiedFacts.push(
      vlMetrics.antiDowngradeModel
        ? `${vlMetrics.antiDowngradeModel} 防降智实测通过`
        : "主力模型防降智实测通过",
    );
  }
  if (vlMetrics?.maxConcurrencyPassed != null && vlMetrics.maxConcurrencyPassed > 0) {
    const speedTxt =
      vlMetrics.measuredAggTps != null && vlMetrics.measuredAggTps > 0
        ? `（聚合 ${Number(vlMetrics.measuredAggTps.toFixed(1))} TPS）`
        : vlMetrics.measuredTpm != null && vlMetrics.measuredTpm > 0
          ? `（${fmtPublicTpm(vlMetrics.measuredTpm)}）`
          : "";
    verifiedFacts.push(`多路并发实测通过 ${vlMetrics.maxConcurrencyPassed} 路${speedTxt}`);
  } else if (capFp?.concurrencyOk === true && capFp.rateLimited429 !== true) {
    verifiedFacts.push("多路并发实测稳定通过，未触发限流");
  }
  if (vlMetrics?.billingStatus === "pass" || capFp?.billingConsistent === true) {
    verifiedFacts.push(
      `实付账单扣费与公开标价一致${
        vlMetrics?.billingRatio && vlMetrics.billingRatio > 0
          ? `（实扣 ${vlMetrics.billingRatio.toFixed(2)}×）`
          : ""
      }`,
    );
  }
  if (capFp?.modelMatch === true && capFp?.toolCallOk === true) {
    verifiedFacts.push("模型返回与标称型号对版，工具调用实测正常");
  } else if (capFp?.modelMatch === true) {
    verifiedFacts.push("模型返回与标称型号一致");
  } else if (capFp?.toolCallOk === true) {
    verifiedFacts.push("工具调用实测正常返回");
  }
  if (vlMetrics?.context32kOk === true) {
    verifiedFacts.push("32K 长上下文对话实测完整通过");
  } else if (capFp?.context16kOk === true) {
    verifiedFacts.push("16K 长对话上下文实测通过");
  }
  if (vlMetrics?.cacheHitVerified === true || capFp?.promptCacheHit === true) {
    verifiedFacts.push("重复对话可命中提示词缓存省钱");
  }
  if (capFp?.imageActualPx?.trim()) {
    verifiedFacts.push(`生图实测输出分辨率 ${capFp.imageActualPx.trim().replace(/\s*x\s*/gi, "×")}`);
  }
  if (supportsInvoice) {
    verifiedFacts.push("站方支持开票 / 企业对公采购");
  }
  if (bil.refundPolicy === "refundable") {
    verifiedFacts.push("站方明示支持余额退款");
  }
  if (verifiedFacts.length === 0) {
    verifiedFacts.push("已收录公开报价目录并纳入周期在线监测");
  }

  const unmeasuredItems: string[] = [];
  if (!vlMetrics?.antiDowngradeStatus && capFp?.modelMatch == null) {
    unmeasuredItems.push("模型是否降智或偷换（暂未实测）");
  }
  if (
    vlMetrics?.maxConcurrencyPassed == null &&
    capFp?.concurrencyOk == null &&
    capFp?.rateLimited429 == null
  ) {
    unmeasuredItems.push("高峰高并发是否限流（暂未实测）");
  }
  const hasCtxMeasured = vlMetrics?.context32kOk != null || capFp?.context16kOk != null;
  const hasBillMeasured = vlMetrics?.billingStatus != null || capFp?.billingConsistent != null;
  if (!hasCtxMeasured && !hasBillMeasured) {
    unmeasuredItems.push("32K 长上下文与实付账单核对（暂未实测）");
  } else {
    if (!hasCtxMeasured) unmeasuredItems.push("32K 长上下文完整度（暂未实测）");
    if (!hasBillMeasured) unmeasuredItems.push("实付账单与标价一致性（暂未实测）");
  }
  if (vlMetrics?.cacheHitVerified == null && capFp?.promptCacheHit == null) {
    unmeasuredItems.push("长对话缓存命中省钱效果（暂未实测）");
  }
  if (!rateConfirmed) {
    unmeasuredItems.push("充值汇率尚未实付核实，以官网下单页为准");
  }

  const techDrawerHint = [
    `7维分 ${Math.round(station.score)}`,
    countryLabel || cdnLabel || "",
    tlsDays != null ? (tlsDays > 14 ? "TLS 正常" : `TLS 剩 ${tlsDays} 天`) : "",
    engineLabel || "",
  ]
    .filter(Boolean)
    .slice(0, 3)
    .join(" · ");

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
    { id: "sec-quotes", label: "模型广场", count: quotesQ.data?.pagination.total || station.modelCount },
    { id: "sec-dossier", label: "验真与开户" },
    { id: "sec-evidence", label: "实测记录", count: evidenceCount },
    { id: "sec-changes", label: "调价动态", count: historyQ.data?.recentChanges?.length },
    { id: "sec-reviews", label: "社区口碑", count: reviewSummary.count },
  ];

  return (
    <div className="min-w-0 max-w-full [overflow-wrap:anywhere] space-y-3 pb-12">
      {/* ===================================================================== */}
      {/* TOP OVERVIEW: Crisp Hero + 4-Col Final Verdict Strip + Flagship Table */}
      {/* ===================================================================== */}
      <section className="min-w-0 overflow-visible rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900">
        <V3PageHeader
          title={station.name}
          className="[&>div>div]:max-w-full"
          leading={
            <ScoreRingGauge score={station.score} isWarn={isWarn} size={36} title={unifiedRating.tooltip} />
          }
          subtitle={<span className="tnum">{heroSubtitleParts.join(" · ")}</span>}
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

        {/* On-Demand Compact 1-Line Quick-Key Form */}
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

        {/* 4-Column Final Verdict Strip (Zero duplication with Hero) */}
        <div
          className={`grid grid-cols-2 gap-px bg-slate-100 lg:grid-cols-4 dark:bg-slate-800 tnum ${
            quickFlagshipModels.length === 0 ? "overflow-hidden rounded-b-xl" : ""
          }`}
        >
          {/* Verdict 1: Stability & Latency */}
          <div className="min-w-0 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">稳定表现</div>
            <div className="mt-1 flex items-center gap-2">
              <button
                type="button"
                onClick={() => scrollToSection("sec-evidence")}
                className="inline-flex items-center gap-2 text-left text-[16px] font-bold leading-tight text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
              >
                <span>{station.uptime30d == null ? "待采样" : `${Math.round(station.uptime30d)}%`}</span>
                <HeartbeatBarChart hbStrip={station.hbStrip || ""} muted={isStaleSnapshot} />
              </button>
            </div>
            <div
              className="mt-1 truncate text-[11px] text-slate-500 dark:text-slate-400"
              title={[kpiUptimeHint, kpiLatencyExtra].filter(Boolean).join(" · ")}
            >
              {kpiUptimeHint}
              {kpiLatencyExtra && <span className="text-slate-400"> · {kpiLatencyExtra}</span>}
            </div>
          </div>

          {/* Verdict 2: Overall Price Level */}
          <div className="min-w-0 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">综合价位</div>
            <div className="mt-1 flex items-center text-[15px] font-bold leading-tight">
              <ReferencePrice pct={station.offPct} guarded={rateGuardedOrExpired} />
            </div>
            <div
              className="mt-1 truncate text-[11px] text-slate-500 dark:text-slate-400"
              title={kpiPriceHint}
            >
              {kpiPriceHint}
            </div>
          </div>

          {/* Verdict 3: Onboarding & Bonus */}
          <div className="min-w-0 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">开户与赠金</div>
            <div className="mt-1 truncate text-[15px] font-bold leading-tight text-slate-900 dark:text-white">
              {kpiOnboardingPrimary}
            </div>
            <div className="mt-1 flex items-center gap-1.5 min-w-0 text-[11px]">
              <span className={`truncate ${registrationStatusBadge.cls}`} title={registrationStatusBadge.text}>
                {registrationStatusBadge.text}
              </span>
              {rawOverviewPayMethods.length > 0 && (
                <PaymentMethodBadges methods={rawOverviewPayMethods} max={3} iconOnly />
              )}
            </div>
          </div>

          {/* Verdict 4: Verification Status */}
          <button
            type="button"
            onClick={() => scrollToSection("sec-dossier")}
            className="min-w-0 bg-white px-3.5 py-3 text-left transition-colors hover:bg-slate-50/80 sm:px-4 dark:bg-slate-900 dark:hover:bg-slate-800/50"
          >
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">验真状态</div>
            <div className="mt-1 flex items-center gap-1.5 min-w-0">
              <span className={`h-2 w-2 shrink-0 rounded-full ${verificationSummary.dotCls}`} aria-hidden="true" />
              <span className={`truncate text-[14px] font-bold leading-tight ${verificationSummary.kpiCls}`}>
                {verificationSummary.kpiLabel}
              </span>
            </div>
            <div className="mt-1 truncate text-[11px] text-slate-500 dark:text-slate-400" title={kpiVerifHint}>
              {kpiVerifHint}
            </div>
          </button>
        </div>

        {/* Flagship Mainstream Models Quick-Lookup Table (inside Top Overview) */}
        {quickFlagshipModels.length > 0 && (
          <div className="overflow-hidden rounded-b-xl border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/45 px-3.5 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-950/35">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                  热门主力模型速查
                </span>
                {!rateGuardedOrExpired && (
                  <span className="text-[11px] text-slate-400">人民币 / 百万 Token</span>
                )}
              </div>
              <button
                type="button"
                onClick={() => scrollToSection("sec-quotes")}
                className="shrink-0 text-[11.5px] font-semibold text-blue-600 hover:underline dark:text-blue-400 tnum"
              >
                查看全部 {(quotesQ.data?.pagination.total || station.modelCount).toLocaleString()} 款模型广场 ↓
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs tnum">
                <thead>
                  <tr className="border-b border-slate-100 bg-white text-[11px] text-slate-400 dark:border-slate-800 dark:bg-slate-900">
                    <th className="py-1.5 pl-3.5 pr-3 font-medium sm:pl-4">模型</th>
                    <th className="px-3 py-1.5 font-medium">分组</th>
                    <th className="px-3 py-1.5 text-right font-medium">输入 / 1M</th>
                    <th className="px-3 py-1.5 text-right font-medium">输出 / 1M</th>
                    <th className="hidden px-3 py-1.5 text-right font-medium sm:table-cell">缓存读</th>
                    <th className="py-1.5 pl-3 pr-3.5 text-right font-medium sm:pr-4">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/75">
                  {quickFlagshipModels.map((item) => {
                    const vendorMeta = getVendorMeta(
                      classifyModelVendor({
                        model_slug: item.modelSlug,
                        canonical: item.canonical,
                        family: item.family,
                      }),
                    );
                    const copyKey = `quick:${item.modelSlug}:${item.groupName}`;
                    const isDef = item.groupName.trim().toLowerCase() === "default";
                    return (
                      <tr
                        key={`${item.modelSlug}-${item.groupName}`}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35"
                      >
                        <td className="py-2 pl-3.5 pr-3 sm:pl-4">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${vendorMeta.dotCls}`}
                              title={vendorMeta.label}
                              aria-hidden="true"
                            />
                            <Link
                              href={`/model/${encodeURIComponent(item.modelSlug)}`}
                              className="truncate font-mono text-[12px] font-semibold text-slate-900 hover:text-blue-600 dark:text-slate-100 dark:hover:text-blue-400"
                            >
                              {item.canonical}
                            </Link>
                            <button
                              type="button"
                              onClick={() => void handleCopyModelId(copyKey, item.copyModelId)}
                              title={
                                copiedIdx === copyKey
                                  ? `已复制：${item.copyModelId}`
                                  : `复制调用名：${item.copyModelId}`
                              }
                              aria-label={`复制调用名 ${item.copyModelId}`}
                              className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors ${
                                copiedIdx === copyKey
                                  ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400"
                                  : "text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                              }`}
                            >
                              {copiedIdx === copyKey ? (
                                <Check className="h-3 w-3" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                              isDef
                                ? "bg-emerald-50/80 text-emerald-700 dark:bg-emerald-950/45 dark:text-emerald-300"
                                : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                            }`}
                          >
                            <span>{item.groupName}</span>
                            {!isDef && item.groupRatio != null && item.groupRatio > 0 && (
                              <span className="font-mono text-[9.5px] opacity-75">×{item.groupRatio}</span>
                            )}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold whitespace-nowrap text-slate-900 dark:text-white">
                          {item.isFree ? (
                            <span className="text-emerald-600 dark:text-emerald-400">¥0 免费</span>
                          ) : rateGuardedOrExpired ? (
                            <span className="font-semibold text-amber-700 dark:text-amber-300">汇率待核</span>
                          ) : (
                            fmtMoney(item.inputCny)
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold whitespace-nowrap text-slate-900 dark:text-white">
                          {item.isFree ? (
                            <span className="text-emerald-600 dark:text-emerald-400">¥0 免费</span>
                          ) : rateGuardedOrExpired ? (
                            <span className="font-semibold text-amber-700 dark:text-amber-300">汇率待核</span>
                          ) : (
                            fmtMoney(item.outputCny)
                          )}
                        </td>
                        <td className="hidden px-3 py-2 text-right font-mono whitespace-nowrap text-slate-500 sm:table-cell">
                          {!rateGuardedOrExpired && item.cacheCny != null ? fmtMoney(item.cacheCny) : "—"}
                        </td>
                        <td className="py-2 pl-3 pr-3.5 text-right whitespace-nowrap sm:pr-4">
                          <div className="inline-flex items-center justify-end gap-2 text-[11px]">
                            <Link
                              href={buildSiteSetupHref(item.modelSlug, item.copyModelId, item.groupName)}
                              className="font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
                            >
                              配端
                            </Link>
                            <span className="text-slate-300 dark:text-slate-700">·</span>
                            <Link
                              href={buildSitePlaygroundHref(item.modelSlug, item.copyModelId, item.groupName)}
                              className="font-medium text-slate-600 hover:text-blue-600 hover:underline dark:text-slate-300 dark:hover:text-blue-400"
                            >
                              实测
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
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

      {/* Sticky Section Anchor Bar (matches real DOM order) */}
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
      {/* SECTION 1: 全站模型广场 (New-API Style Cards + Compact Table Toggle)     */}
      {/* ===================================================================== */}
      <SiteModelPlazaSection
        key={siteId}
        stationName={station.name}
        modelCount={station.modelCount}
        verifiedCount={verifiedCount}
        coverageLow={coverageLow}
        coverageTitle={coverageTitle}
        groups={station.groups}
        selectedGroupName={selectedGroupName}
        onSelectGroup={setSelectedGroupName}
        qSearch={qSearch}
        onSearchChange={setQSearch}
        urlModelParam={urlModelParam}
        qLane={qLane}
        onLaneChange={setQLane}
        availableQuoteChannels={availableQuoteChannels}
        quoteChannels={quoteChannels}
        onToggleChannel={toggleQuoteChannel}
        onClearChannels={() => {
          setQuoteChannels([]);
          setQPage(1);
        }}
        quotesData={quotesQ.data}
        quotesLoading={quotesQ.isLoading}
        qPage={qPage}
        onPageChange={setQPage}
        rateGuarded={rateGuardedOrExpired}
        modelPlazaQuotaDisplay={Boolean(bil.modelPlazaQuotaDisplay)}
        topupNote={station.topupNote}
        isStaleSnapshot={isStaleSnapshot}
        liveCheck={liveCheck}
        liveChecking={liveChecking}
        liveCheckErr={liveCheckErr}
        onLivePriceCheck={() => void handleLivePriceCheck()}
        buildSiteSetupHref={buildSiteSetupHref}
        buildSitePlaygroundHref={buildSitePlaygroundHref}
        renderModelKeyBadge={renderModelKeyBadge}
        renderModelPerfBadge={renderModelPerfBadge}
        renderQuoteExpandedPanel={renderQuoteExpandedPanel}
        renderCardDetailNotes={renderCardDetailNotes}
      />

      {/* ===================================================================== */}
      {/* SECTION 2: 验真结论、开户须知与公告 (Human-Plain + Collapsed Tech Drawer) */}
      {/* ===================================================================== */}
      <section
        id="sec-dossier"
        aria-label="验真结论、开户须知与公告"
        className="scroll-mt-[112px] min-w-0 overflow-hidden rounded-xl border border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <V3SectionHeader
          title="验真结论、开户须知与公告"
          right={
            station.dossier?.lastAnnouncementAt ? (
              <span className="text-[11px] text-slate-400 tnum">
                公告更新 {station.dossier.lastAnnouncementAt}
              </span>
            ) : null
          }
        />

        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {/* Block A · 验真结论与靠谱度 (Human-plain Chinese, zero jargon, zero contradiction) */}
          <div className="space-y-3 px-3.5 py-3.5 sm:px-4 tnum">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11.5px] font-semibold ${verificationSummary.badgeCls}`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${verificationSummary.dotCls}`}
                    aria-hidden="true"
                  />
                  <span>{verificationSummary.badgeLabel}</span>
                </span>
                <p
                  className={`text-[13.5px] font-semibold leading-snug ${
                    hasDossierRisk
                      ? "text-rose-700 dark:text-rose-300"
                      : "text-slate-900 dark:text-white"
                  }`}
                >
                  {verificationSummary.headline}
                </p>
              </div>
              {verifiedCount > 0 && (
                <span
                  title={coverageTitle}
                  className="shrink-0 text-[11.5px] text-slate-500 dark:text-slate-400"
                >
                  实测可调 <strong className="font-mono text-slate-800 dark:text-slate-100">{verifiedCount}</strong> / {station.modelCount} 款
                </span>
              )}
            </div>

            {allRiskNotes.length > 0 && (
              <div className="flex items-start gap-2 rounded-lg border border-rose-200/80 bg-rose-50/75 px-3 py-2 text-[12px] text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>已发现风险：{allRiskNotes.join(" · ")}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 pt-1 md:grid-cols-2">
              {/* Left: Verified Facts */}
              <div className="min-w-0 space-y-2">
                <div className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                  已核实的事实
                </div>
                <ul className="space-y-1.5 text-[12px] leading-relaxed text-slate-700 dark:text-slate-200">
                  {verifiedFacts.map((fact) => (
                    <li key={fact} className="flex items-start gap-2">
                      <Check
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                        aria-hidden="true"
                      />
                      <span>{fact}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Right: Unmeasured Items + Honest User CTA */}
              <div className="min-w-0 space-y-2.5 md:border-l md:border-slate-100 md:pl-4 dark:md:border-slate-800">
                <div className="text-[11.5px] font-semibold text-slate-500 dark:text-slate-400">
                  暂未实测的项目
                </div>
                {unmeasuredItems.length > 0 ? (
                  <ul className="space-y-1.5 text-[12px] leading-relaxed text-slate-500 dark:text-slate-400">
                    {unmeasuredItems.map((item) => (
                      <li key={item} className="flex items-start gap-2">
                        <span
                          className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300 dark:bg-slate-600"
                          aria-hidden="true"
                        />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[12px] leading-relaxed text-emerald-700 dark:text-emerald-300">
                    核心真伪、并发、长对话与账单扣费均已完成实测，仍建议正式大额充值前先小额试跑。
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={openFocusedKeyTester}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    <span>用我的 Key 实测真伪</span>
                  </button>
                  <Link
                    href="/submit?kind=供Key实测认证"
                    className="text-[12px] font-medium text-slate-500 hover:text-blue-600 hover:underline dark:text-slate-400 dark:hover:text-blue-400"
                  >
                    站长申请送测 →
                  </Link>
                </div>
              </div>
            </div>
          </div>

          {/* Block B · 开户、支付与客服 (Clean 3-col hairline row) */}
          <div className="grid grid-cols-1 gap-px bg-slate-100 lg:grid-cols-3 dark:bg-slate-800">
            {/* Col 1: Registration, Invite Code & Signup Bonus */}
            <div className="min-w-0 space-y-2 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                注册与邀请码
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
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
                {requiresInviteCode ? (
                  <span className="inline-flex items-center rounded-md border border-amber-200/90 bg-amber-50/85 px-2 py-0.5 font-semibold text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300">
                    需邀请码
                  </span>
                ) : effectiveRegistrationEnabled === true || noticeInviteSignals.explicitNoInvite ? (
                  <span className="inline-flex items-center rounded-md border border-emerald-200/80 bg-emerald-50/60 px-2 py-0.5 font-medium text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300">
                    无需邀请码
                  </span>
                ) : null}
                {hasOptionalInviteReward && (
                  <span className="inline-flex items-center rounded-md border border-blue-200/85 bg-blue-50/80 px-2 py-0.5 font-medium text-blue-700 dark:border-blue-800/75 dark:bg-blue-950/50 dark:text-blue-300">
                    选填邀请码有礼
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
              </div>

              {displayLoginMethods.length > 0 && (
                <div className="text-[11.5px] leading-snug text-slate-600 dark:text-slate-300">
                  <span className="text-slate-400">登录方式：</span>
                  {displayLoginMethods.join(" · ")}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11.5px] tnum">
                {observedBonusUsd != null && (
                  <span
                    title={observed?.title}
                    className="inline-flex items-center rounded-md border border-emerald-200/85 bg-emerald-50/80 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:border-emerald-800/75 dark:bg-emerald-950/55 dark:text-emerald-300"
                  >
                    注册即送 ${usdCreditFmt.format(observedBonusUsd)}（实测）
                  </span>
                )}
                {showSeparateDeclaredBonus && declaredBonusUsd != null && (
                  <span
                    title={declared?.title}
                    className="inline-flex items-center rounded-md border border-amber-200/85 bg-amber-50/85 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-800 dark:border-amber-800/75 dark:bg-amber-950/50 dark:text-amber-300"
                  >
                    标称送 ${usdCreditFmt.format(declaredBonusUsd)}
                  </span>
                )}
                {hasCheckin && (
                  <span
                    title={CHECKIN_TIP}
                    className="inline-flex items-center rounded-md border border-slate-200/85 bg-slate-50/80 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200"
                  >
                    每日签到
                  </span>
                )}
                {station.hasFree && (
                  <span className="inline-flex items-center rounded-md border border-sky-200/85 bg-sky-50/80 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:border-sky-800/75 dark:bg-sky-950/50 dark:text-sky-300">
                    含免费模型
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
                      className="text-left text-[11.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                    >
                      站方公告提及福利活动，见下方公告
                    </button>
                  ) : (
                    <span className="text-[11.5px] text-slate-400 dark:text-slate-500">
                      暂未收录体验金，先小额试跑更稳妥
                    </span>
                  )
                )}
              </div>
            </div>

            {/* Col 2: Min Top-up, Exchange Rate & Payments */}
            <div className="min-w-0 space-y-2 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900 tnum">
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

            {/* Col 3: Support & Direct Contacts */}
            <div className="min-w-0 space-y-2 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                客服与直达
              </div>
              {!hasUnlockedDomain ? (
                maskedContactParts.length > 0 ? (
                  <div className="space-y-1.5 text-[12px] text-slate-600 dark:text-slate-300">
                    <div>已收录 {maskedContactSummary}</div>
                    <button
                      type="button"
                      disabled={revealing}
                      onClick={() => void handleUnlockDomain()}
                      className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/75 px-2.5 py-1 text-[11.5px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                    >
                      <Unlock className="h-3 w-3" />
                      <span>{revealing ? "解锁中…" : "解锁客服与文档入口"}</span>
                    </button>
                  </div>
                ) : station.dossier?.supportGrade === "NONE" ? (
                  <div className="text-[12px] font-medium text-rose-600 dark:text-rose-400">
                    未探测到客服群、工单或公开文档
                  </div>
                ) : (
                  <div className="text-[12px] text-slate-400 dark:text-slate-500">
                    暂未收录公开客服方式
                  </div>
                )
              ) : intelLinks.length > 0 || intelCopyContacts.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {intelLinks.map((lnk) => (
                    <a
                      key={lnk.key}
                      href={lnk.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 rounded-md border border-slate-200/90 bg-white px-2 py-0.5 text-[11.5px] font-medium text-blue-700 transition-colors hover:border-blue-300 hover:bg-blue-50/60 dark:border-slate-700 dark:bg-slate-900 dark:text-blue-300"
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
                  未探测到客服群、工单或公开文档
                </div>
              ) : (
                <div className="text-[11.5px] text-slate-400 dark:text-slate-500">
                  暂未收录公开客服方式
                </div>
              )}
            </div>
          </div>

          {/* Block C · 站方公告与使用规则 (only when present) */}
          {hasNoticeOrPolicyBand && (
            <div id="sec-dossier-notice" className="space-y-2.5 px-3.5 py-3 sm:px-4">
              {(intelNotice || intelNoticeLocked) && (
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                      站方公告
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
                    使用须知与红线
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

          {/* Tier 2 · Default-Collapsed On-Demand Technical Drawer */}
          <div className="bg-slate-50/40 dark:bg-slate-950/25">
            <button
              type="button"
              onClick={() => setTechDetailsOpen((v) => !v)}
              aria-expanded={techDetailsOpen}
              className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-slate-100/60 sm:px-4 dark:hover:bg-slate-800/40"
            >
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                <span>查看技术底细与七维评分拆解</span>
                {techDetailsOpen ? (
                  <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                )}
              </span>
              {techDrawerHint && (
                <span className="truncate text-[11px] text-slate-400 tnum dark:text-slate-500">
                  {techDrawerHint}
                </span>
              )}
            </button>

            {techDetailsOpen && (
              <div className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800 tnum">
                {/* 7-Dim Score Breakdown + Hidden Cost Reference */}
                <div className="space-y-2 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
                  {station.dims.length > 0 && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11.5px]">
                      <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                        <span>七维评分明细</span>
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

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11.5px] text-slate-600 dark:border-slate-800 dark:text-slate-300">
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

                {/* Infrastructure, Engine & Tenure Details (3-col hairline grid) */}
                <div className="grid grid-cols-1 gap-px bg-slate-100 lg:grid-cols-3 dark:bg-slate-800">
                  {/* Server Network & TLS */}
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
                      {typeof inf.asnOrg === "string" && inf.asnOrg.trim() && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {inf.asnOrg.trim()}
                        </span>
                      )}
                      {asnLabel && (
                        <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                          {asnLabel}
                        </span>
                      )}
                      {hasHttp3 && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          HTTP/3
                        </span>
                      )}
                      {hasCors && (
                        <span className="rounded bg-teal-50 px-1.5 py-0.5 font-medium text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                          支持跨域直连
                        </span>
                      )}
                      {!cdnLabel && !countryLabel && !asnLabel && !hasHttp3 && !hasCors && !inf.tlsIssuer && (
                        <span className="text-[11.5px] text-slate-400">线路底细采集整理中</span>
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

                  {/* Engine & Native Protocols */}
                  <div className="min-w-0 space-y-1.5 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
                    <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      底层引擎与原生协议
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                      {engineLabel && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                          {engineLabel}
                        </span>
                      )}
                      {loginGroupsCount > 0 && (
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          登录可选 {loginGroupsCount} 组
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

                  {/* Tenure, Traffic & Owner Cluster */}
                  <div className="min-w-0 space-y-1.5 bg-white px-3.5 py-3 sm:px-4 dark:bg-slate-900">
                    <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      域名资历、热度与同主体
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-slate-800 dark:text-slate-100">
                      {ageText && <span className="font-semibold">{ageText}</span>}
                      {rankText && <span className="font-semibold">全球 {rankText}</span>}
                      {effectiveClusterSize && effectiveClusterSize >= 2 && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          同主体 {effectiveClusterSize} 站
                        </span>
                      )}
                      {!ageText && !rankText && !effectiveClusterSize && (
                        <span className="text-slate-400">资历信息持续收录中</span>
                      )}
                    </div>
                    {(perf24hSr != null || perf24hReqs != null || totalUsers != null || weekTokInfo) && (
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {perf24hSr != null && perf24hSr > 0 && (
                          <span>24h 成功率 {fmtRateCompact(perf24hSr)}%</span>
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
                            className={weekTokInfo.outlier ? "text-slate-400" : ""}
                          >
                            {weekTokInfo.outlier ? "自报周量异常（未采信）" : `站称周用 ${weekTokInfo.text} Token`}
                          </span>
                        )}
                      </div>
                    )}
                    {(inf.registrar || inf.expiresAt) && (
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {inf.registrar && <span className="truncate max-w-full">注册商：{inf.registrar}</span>}
                        {inf.expiresAt && <span>到期：{inf.expiresAt}</span>}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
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
      {/* SECTION 4: 调价动态、30 天走势与同行对照 (Clean flat panels, ZERO nesting) */}
      {/* ===================================================================== */}
      <section
        id="sec-changes"
        aria-label={isBadgeDossierMode ? "调价动态与 30 天走势" : "调价动态、30 天走势与同行对照"}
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

      </section>

      {/* ===================================================================== */}
      {/* SECTION 5: 社区口碑与真实反馈 (Clean flat panels, ZERO nesting)           */}
      {/* ===================================================================== */}
      <section
        id="sec-reviews"
        aria-label="社区口碑与真实反馈"
        className="scroll-mt-[112px] space-y-3"
      >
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
