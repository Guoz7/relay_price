import { Fragment, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "wouter";
import {
  AlertTriangle,
  Building2,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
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
  Sparkles,
  Star,
  Terminal,
  Unlock,
  Wrench,
  X,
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
  stationMonogram,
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
import { appStore, useAppStore } from "../lib/store";
import { buildSelfOpUrl } from "../lib/utm";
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
import { AuthenticityShieldPill, resolveAuthenticityShield } from "../components/StabilityMeter";
import { getUnifiedRating } from "../components/StationIdentity";
import { StationZeroOpenDossier } from "../components/StationZeroOpenDossier";

const PAY_METHOD_ZH: Record<string, string> = {
  alipay: "支付宝",
  ali: "支付宝",
  zfb: "支付宝",
  "支付宝": "支付宝",
  wechat: "微信支付",
  wxpay: "微信支付",
  weixin: "微信支付",
  wx: "微信支付",
  "微信": "微信支付",
  "微信支付": "微信支付",
  stripe: "银行卡 / Stripe",
  card: "银行卡",
  credit_card: "银行卡 / 信用卡",
  unionpay: "银联云闪付",
  usdt: "加密货币 USDT",
  crypto: "加密货币 USDT",
  epay: "易支付",
  card_shop: "发卡网兑换码",
  redeem: "兑换码充值",
  paypal: "国际 PayPal",
  applepay: "Apple Pay",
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
  return out;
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
  const searchStr = useSearch();
  const searchQs = new URLSearchParams(searchStr);
  const urlModelParam = (searchQs.get("model") || "").trim();
  const urlGroupParam = (searchQs.get("group") || "").trim();
  const decodedParam = decodeURIComponent(params.domain || "").trim();
  const rawParam = decodedParam.startsWith("rp_") ? decodedParam : decodedParam.toLowerCase();
  const { compare, siteTokenMap, authToken } = useAppStore();
  const qc = useQueryClient();

  const [tab, setTab] = useState<"quotes" | "history" | "setup">("quotes");
  const [setupClientTab, setSetupClientTab] = useState<"gui" | "cli">("gui");
  const [selectedGroupName, setSelectedGroupName] = useState<string | null>(urlGroupParam || null);
  const [qSearch, setQSearch] = useState("");
  const [qLane, setQLane] = useState("all");
  const [quoteChannels, setQuoteChannels] = useState<ChannelTagId[]>([]);
  const [qPage, setQPage] = useState(1);
  const [expandedQuoteKey, setExpandedQuoteKey] = useState<string | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<string | null>(null);
  const [devTechOpen, setDevTechOpen] = useState(false);

  const [revealed, setRevealed] = useState<RevealSiteResponse | null>(() =>
    rawParam ? getCachedReveal(rawParam) : null,
  );
  const [revealing, setRevealing] = useState(false);
  const [revealErr, setRevealErr] = useState("");
  const [liveCheck, setLiveCheck] = useState<SiteLivePriceCheckResponse | null>(null);
  const [liveChecking, setLiveChecking] = useState(false);
  const [liveCheckErr, setLiveCheckErr] = useState("");
  const [hiddenCostsOverride, setHiddenCostsOverride] = useState<boolean | null>(null);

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

  useEffect(() => {
    setSelectedGroupName(urlGroupParam || null);
    setQuoteChannels([]);
    setQPage(1);
    setExpandedQuoteKey(null);
    setRevealErr("");
    setLiveCheck(null);
    setLiveCheckErr("");
    setHiddenCostsOverride(null);
    setRevealed(
      (stationToken ? getCachedReveal(stationToken) : null) ||
        (rawParam ? getCachedReveal(rawParam) : null),
    );
  }, [rawParam, stationToken, urlGroupParam]);

  const toggleQuoteChannel = (tag: ChannelTagId) => {
    setQuoteChannels((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
    setQPage(1);
  };

  const quotesQ = useQuery({
    queryKey: ["site-quotes", rawParam, qSearch.trim(), qLane, quoteChannels.join(","), qPage],
    queryFn: () =>
      fetchSiteQuotes(rawParam, {
        q: qSearch.trim(),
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
    enabled: !!rawParam && tab === "setup",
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
  } = detailQ.data;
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
  const defaultExpandHiddenCosts =
    hiddenCosts.retryRiskLevel === "high" ||
    hiddenCosts.ttftGrade === "slow" ||
    station.hasCaveatGroups ||
    station.priceZone === "extreme-low-risk";
  const isHiddenCostsOpen = hiddenCostsOverride ?? defaultExpandHiddenCosts;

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

  const selectedGroup = selectedGroupName
    ? station.groups.find((g) => g.name === selectedGroupName) ?? null
    : null;
  const ratioScale = selectedGroup ? selectedGroup.ratio : 1;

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
  const strip = (station.hbStrip || "............").slice(-12).padStart(12, ".");
  const hbValidChars = strip.split("").filter((ch) => /[olsxe]/i.test(ch));
  const hbOkCount = hbValidChars.filter((ch) => /[ol]/i.test(ch)).length;
  const hbPct = hbValidChars.length > 0 ? Math.round((hbOkCount / hbValidChars.length) * 100) : null;

  // Extract human-friendly onboarding & payment facts (RMB-unified) + raw developer profile
  const dp = (station.deepProfile || {}) as Record<string, any>;
  const eng = dp.engine || {};
  const onb = dp.onboarding || {};
  const bil = dp.billing || {};
  const cap = dp.capabilities || {};
  const inf = dp.infra || {};
  const sup = dp.support || {};
  const mods = cap.modalities || {};

  const payChips = translatePayMethods(bil.payMethods);
  const unitCnyRate = station.topupPrice != null && station.topupPrice > 0 ? station.topupPrice : 1;
  const trialBonusCny =
    typeof onb.newUserQuota === "number" && onb.newUserQuota > 0
      ? Number(((onb.newUserQuota / 500000) * unitCnyRate).toFixed(2))
      : null;
  const minTopupText = formatCnyQuotaAmount(bil.minTopup, unitCnyRate);
  const minTopupCny = parseMinTopupCny(bil.minTopup, unitCnyRate);
  const isHighMinTopup =
    minTopupCny != null && minTopupCny >= 10 && trialBonusCny == null && !station.hasFree;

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
  const primaryModelSlug = urlModelParam || primaryFlagship?.modelSlug || "deepseek-v4.1-flash";
  const primaryRawModel =
    primaryFlagship && "rawModelName" in primaryFlagship && typeof (primaryFlagship as Record<string, unknown>).rawModelName === "string"
      ? String((primaryFlagship as Record<string, unknown>).rawModelName)
      : primaryFlagship?.canonical ?? null;

  const buildSiteSetupHref = (modelSlug?: string, rawModel?: string | null) => {
    const qs = new URLSearchParams();
    qs.set("mode", isSelfOperated ? "onekey" : "custom");
    if (station.name) qs.set("name", station.name);
    if (!showMaskUnlock && !isMaskedDomain(baseUrl)) {
      qs.set("baseUrl", baseUrl);
    }
    if (modelSlug) qs.set("model", modelSlug);
    if (rawModel) qs.set("rawModel", rawModel);
    if (modelSlug && modelSlug.toLowerCase().includes("claude") && cap.anthropicApi) {
      qs.set("protocol", "anthropic");
    }
    return `/setup?${qs.toString()}`;
  };

  const buildSitePlaygroundHref = (modelSlug?: string) =>
    modelSlug ? `/playground?model=${encodeURIComponent(modelSlug)}` : "/playground";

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
  const unifiedRating = getUnifiedRating(station.score, station.verifLevel, station.grade);
  const shieldState = resolveAuthenticityShield({
    verifLevel: station.verifLevel,
    verifReports: verifList.map((v) => ({
      tier: v.tier,
      verdict: v.verdict,
      modelSlug: v.modelSlug ?? null,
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

  type ModelKeyProof = {
    passed: boolean;
    iqPassed?: number | null;
    iqTotal?: number | null;
    iqScore?: number | null;
    authScore?: number | null;
    ttftMs?: number | null;
    cachePct?: number | null;
  };
  const keyProofMap = new Map<string, ModelKeyProof>();
  for (const s of observations?.spots ?? []) {
    const key = (s.model_slug || "").trim().toLowerCase();
    if (!key) continue;
    const ok = s.ok === 0 ? false : s.passed === 1 || (s.ok === 1 && s.passed !== 0);
    if (!keyProofMap.has(key)) {
      keyProofMap.set(key, {
        passed: ok,
        iqScore: s.iq_score,
        authScore: s.authenticity_score,
        ttftMs: s.ttft_ms,
      });
    }
  }
  for (const v of verifList) {
    const key = (v.modelSlug || "").trim().toLowerCase();
    if (!key || key === "unknown") continue;
    const ok = ["authentic", "verified_live", "pass"].includes((v.verdict || "").toLowerCase());
    const prev = keyProofMap.get(key);
    keyProofMap.set(key, {
      passed: prev?.passed ?? ok,
      iqPassed: v.iqPassed ?? prev?.iqPassed ?? null,
      iqTotal: v.iqTotal ?? prev?.iqTotal ?? null,
      iqScore: prev?.iqScore ?? null,
      authScore: prev?.authScore ?? null,
      ttftMs: v.ttftMs ?? prev?.ttftMs ?? null,
      cachePct: v.cacheHitRate != null ? Math.round(v.cacheHitRate * 100) : prev?.cachePct ?? null,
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
        return mk === s1 || mk === s2;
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
    if (!hit) return null;
    const srTxt = hit.sr != null ? `24h ${Math.round(hit.sr)}%` : "";
    const latTxt = hit.ttftSec != null ? `${hit.ttftSec}s` : "";
    const tpsTxt = hit.tps != null ? `${Math.round(hit.tps)}t/s` : "";
    const bits = [srTxt, latTxt, tpsTxt].filter(Boolean).join("·");
    if (!bits) return null;
    return (
      <span
        className="inline-flex items-center whitespace-nowrap rounded bg-teal-50 px-1.5 py-[1px] text-[10px] font-semibold text-teal-700 ring-1 ring-teal-200/80 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/80 tnum"
        title={`24h 模型实况：${bits}${hit.reqs != null ? ` (${hit.reqs}次样本)` : ""}`}
      >
        {bits}
      </span>
    );
  };
  const renderModelKeyBadge = (slug?: string | null, canonical?: string | null) => {
    const k1 = (slug || "").trim().toLowerCase();
    const k2 = (canonical || "").trim().toLowerCase();
    const proof = (k1 && keyProofMap.get(k1)) || (k2 && keyProofMap.get(k2)) || null;
    if (!proof) return null;
    const iqTxt =
      proof.iqPassed != null && proof.iqTotal != null && proof.iqTotal > 0
        ? `IQ ${proof.iqPassed}/${proof.iqTotal}`
        : proof.iqScore != null
          ? `IQ ${proof.iqScore}`
          : proof.authScore != null
            ? `真实度 ${proof.authScore}`
            : "";
    return (
      <span
        className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-[1px] text-[10px] font-bold leading-tight ${
          proof.passed
            ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/85 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800"
            : "bg-rose-50 text-rose-700 ring-1 ring-rose-200/85 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800"
        }`}
        title={`已通过站外/站内 Key 智商与真伪指纹实测${iqTxt ? `（${iqTxt}）` : ""}`}
      >
        <KeyRound className="h-2.5 w-2.5 shrink-0" />
        <span>{proof.passed ? (iqTxt ? `Key已验·${iqTxt}` : "Key指纹已验") : "Key异常"}</span>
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
                        {ok ? "✓ L3实测通过" : "✕ 未通过"} · {s.source_kind}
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
                    {` (${v.tier}) · ${v.verdict}`}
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
    <div className="min-w-0 max-w-full overflow-x-clip space-y-3 pb-10">
      {/* Compact Breadcrumb + Hero Action Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2.5">
        <div className="flex items-start sm:items-center gap-2.5 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-base font-black text-blue-700 ring-1 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900">
            {stationMonogram(station.name, effectiveDomain)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
              <h1 className="max-w-full truncate text-[19px] sm:text-[21px] font-semibold leading-tight tracking-tight text-slate-900 dark:text-white">
                {station.name}
              </h1>
              <span
                title={unifiedRating.tooltip}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-bold tnum ${
                  unifiedRating.tone === "warn"
                    ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300"
                    : unifiedRating.tone === "verified"
                      ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300"
                      : "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300"
                }`}
              >
                {unifiedRating.badgeText} · {unifiedRating.label}
              </span>
              <AuthenticityShieldPill
                state={shieldState}
                compact
                onClick={() => {
                  const el = document.getElementById("site-login-stability");
                  if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
              />
              <PartnerTierBadge tier={stationPartnerTier} />
              {supportsInvoice && (
                <span
                  className="inline-flex items-center rounded-md bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-700 ring-1 ring-teal-200/80 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/75"
                  title="已登记支持企业对公采购与增值税发票开具"
                >
                  可开票
                </span>
              )}
              <span className="font-mono text-xs text-slate-500 break-all sm:break-normal">{effectiveDomain}</span>
              {showMaskUnlock && (
                <button
                  type="button"
                  disabled={revealing}
                  onClick={() => void handleUnlockDomain()}
                  title="域名已防搬运脱敏，点击立即解锁并显示完整真实地址"
                  className="inline-flex items-center gap-1 rounded-md border border-blue-200/90 bg-blue-50/85 px-2 py-0.5 text-[11px] font-semibold text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/60"
                >
                  <Unlock className="h-3 w-3" />
                  <span>{revealing ? "解锁中…" : "解锁完整地址"}</span>
                </button>
              )}
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                  station.status === "active"
                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : station.status === "gateway"
                      ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                      : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    station.status === "active"
                      ? "bg-emerald-500"
                      : station.status === "gateway"
                        ? "bg-blue-500"
                        : "bg-rose-500"
                  }`}
                />
                {station.status === "active" ? "接口正常" : station.status === "gateway" ? "在线网关（登录见价）" : "异常/失联"}
              </span>
              {station.priceZone === "extreme-low-risk" && (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-300/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/80"
                  title={PRICE_ZONE_META["extreme-low-risk"].description}
                >
                  <AlertTriangle className="h-3 w-3 text-rose-600 dark:text-rose-400" />
                  极低价·需核实
                </span>
              )}
              {isWarn && (
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                  <ShieldAlert className="h-3 w-3" /> 避坑预警
                </span>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>收录 {station.modelCount} 款模型</span>
              <span>· {station.groupCount} 个分组</span>
              {station.topupPrice != null && (
                <span title={station.topupNote || undefined}>
                  · 按实付人民币折算（比例 ¥{station.topupPrice}
                  {station.topupNote && station.topupNote.includes("未改") ? " · 1:1 账面" : ""}）
                </span>
              )}
              {passport?.rateGrade === "L-D" && (
                <span
                  className="inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-800 ring-1 ring-amber-300/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/80"
                  title="充值系数未知或疑似出厂默认 7.3，拒绝误导折算人民币"
                >
                  汇率未核实
                </span>
              )}
              <span>· 快照更新 {formatRelativeTime(station.fetchedAt)}</span>
              {isStaleSnapshot ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10.5px] font-bold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                  快照超 48h · 建议点下方实时核对
                </span>
              ) : fetchedAgeHours !== null && fetchedAgeHours <= 24 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                  24h 内已更新
                </span>
              ) : null}
            </div>

            {/* Header Field-Tested Thresholds & Protocol Compatibility Pills */}
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 tnum">
              {trialBonusCny != null ? (
                <span
                  className="inline-flex items-center rounded-md bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75"
                  title="注册新账号含体验金，可先免试核验"
                >
                  可免试 · 体验金约 ¥{trialBonusCny}
                </span>
              ) : station.hasFree ? (
                <span
                  className="inline-flex items-center rounded-md bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75"
                  title="支持 0 元免费模型或注册体验金"
                >
                  可免试 · 含免费模型
                </span>
              ) : null}

              {minTopupCny != null ? (
                <span
                  className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10.5px] font-semibold ${
                    isHighMinTopup
                      ? "bg-amber-50 text-amber-800 ring-1 ring-amber-300/85 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/80"
                      : "bg-teal-50 text-teal-700 ring-1 ring-teal-200/80 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/75"
                  }`}
                  title={
                    isHighMinTopup
                      ? `最低起充 ¥${minTopupCny} 且无免费试测额度，充值前建议先核查口碑或用沙盒对比`
                      : `最低起充门槛约 ¥${minTopupCny}`
                  }
                >
                  {isHighMinTopup ? `¥${minTopupCny}起充·无免试` : `¥${minTopupCny}起充`}
                </span>
              ) : minTopupText ? (
                <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700">
                  最低起充 {minTopupText}
                </span>
              ) : !station.hasFree && trialBonusCny == null ? (
                <span
                  className="inline-flex items-center rounded-md bg-slate-100/90 px-2 py-0.5 text-[10.5px] font-normal text-slate-500 dark:bg-slate-800/80 dark:text-slate-400"
                  title="公开接口未返回最低起充金额，建议进官网充值页确认"
                >
                  起充未明
                </span>
              ) : null}

              {headerProtocols.map((proto) => (
                <span
                  key={proto.key}
                  className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold ${proto.cls}`}
                  title={proto.tip}
                >
                  {proto.label}
                </span>
              ))}

              {cap.cacheReadCov != null && cap.cacheReadCov > 0 && (
                <span
                  className="inline-flex items-center rounded-md bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/75"
                  title="站内公开支持上下文缓存读取折扣的模型覆盖比例"
                >
                  缓存读 {cap.cacheReadCov}%
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Crisp Action Group (Unified MarketPage button geometry) */}
        <div className="grid w-full grid-cols-2 gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
          <SmartGateActionButton
            passport={passport}
            domain={effectiveDomain}
            siteToken={station.siteToken}
            name={station.name}
            compact
            className="w-full justify-center min-h-[34px] sm:w-auto sm:min-h-[28px] !rounded-lg !px-2.5 !py-1.5 !text-xs"
            onOpenPreview={() => appStore.openMiniBrowser(siteId, station.name, station.siteToken)}
            onOpenCompanion={() => appStore.openMiniBrowser(siteId, station.name, station.siteToken)}
            onOpenOutbound={() => void handleOutboundVisit("visit")}
          />
          <Link
            href={buildSiteSetupHref(primaryModelSlug, primaryRawModel)}
            className="inline-flex min-h-[34px] sm:min-h-0 items-center justify-center gap-1 rounded-lg border border-emerald-200/90 bg-emerald-50/85 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-600 dark:hover:text-white"
            title="带入当前站点与主力模型，10 秒复制 Claude Code / Cherry Studio / Cursor 配置"
          >
            <Wrench className="h-3 w-3 shrink-0" /> 10 秒配端
          </Link>
          <Link
            href={buildSitePlaygroundHref(primaryModelSlug)}
            className="inline-flex min-h-[34px] sm:min-h-0 items-center justify-center gap-1 rounded-lg border border-indigo-200/90 bg-indigo-50/75 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-600 hover:text-white dark:border-indigo-800/80 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-600 dark:hover:text-white"
            title="进入 L1 免费实测沙盒横向对比 TTFT、吞吐与费用"
          >
            <FlaskConical className="h-3 w-3 shrink-0" /> 实测沙盒
          </Link>
          <button
            type="button"
            onClick={() => appStore.openKeyTester(siteId, station.name, resolvedTesterBaseUrl)}
            className="inline-flex min-h-[34px] sm:min-h-0 items-center justify-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
          >
            <ShieldCheck className="h-3 w-3 shrink-0" /> 测 Key
          </button>
          <button
            type="button"
            onClick={handleToggleCompare}
            className={`inline-flex min-h-[34px] sm:min-h-0 items-center justify-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
              isCmp
                ? "border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            }`}
          >
            <Scale className="h-3 w-3 shrink-0" /> {isCmp ? "已加对比" : "+对比"}
          </button>
          <button
            type="button"
            disabled={revealing}
            onClick={() => void handleOutboundVisit("visit")}
            className="inline-flex min-h-[34px] sm:min-h-0 items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            去官网 <ExternalLink className="h-3 w-3 shrink-0" />
          </button>
        </div>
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

      {/* First-Screen Zero-Open Full Station Dossier */}
      <StationZeroOpenDossier
        dossier={station.dossier}
        channelTags={station.channelTags}
        siteId={station.siteToken || station.domain}
        mode="full-card"
        onTagClick={(tag) => {
          toggleQuoteChannel(tag);
          setTab("quotes");
          const el = document.getElementById("site-quotes-section");
          if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
        onOpenShots={() => {
          const el = document.getElementById("site-shots-section");
          if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
      />

      {/* Compact 7-Gate Deterministic Passport Bar (click to expand full 7-row breakdown) */}
      {passport && <SevenGateDetailCard passport={passport} defaultExpanded={false} />}

      {/* High-Density L1/Token/Key Stability Strip (click to expand L2 channels, token models & Key reports) */}
      <div id="site-login-stability">
        <SiteLoginStabilityBanner
          data={observations}
          verifications={verifList}
          defaultExpanded={false}
          onOpenKeyTester={() => appStore.openKeyTester(siteId, station.name, resolvedTesterBaseUrl)}
        />
      </div>

      {/* Executive 2-Card Bento Row: Left = "稳不稳 & 7维多层证据", Right = "实付参考 & 分组试算" */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 lg:items-start">
        {/* Card 1: Stability, 7-Dim Matrix & Multi-Layer Evidence */}
        <section className="flex min-w-0 flex-col gap-2.5 overflow-hidden rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900">
          <div className="min-w-0">
            <div className="flex items-start sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-sm font-black text-white tnum dark:bg-blue-600">
                  {station.grade}
                </span>
                <div className="min-w-0">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="text-base font-extrabold tnum">{station.score.toFixed(1)} 分</span>
                    <span className="text-[11.5px] font-medium text-slate-500">
                      {isWarn ? "实测发现异常风险" : isProbed ? "已人工/实测核验" : "公开接口巡检（未人工实测）"}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                    {station.trafficRank && (
                      <span className="font-semibold text-blue-600 dark:text-blue-400">热门 {fmtRank(station.trafficRank)}</span>
                    )}
                    <span>{fmtAgeShort(station.domainAgeDays)}</span>
                    {reputationScore != null && <span>· 口碑 {reputationScore}/100</span>}
                  </div>
                </div>
              </div>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${
                  isWarn
                    ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                    : isProbed
                      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                      : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {isWarn ? "风险预警" : isProbed ? "实测通过" : "自动巡检"}
              </span>
            </div>

            {/* Single Clean 12-Capsule Heartbeat Bar (Unified Green for 'o' & 'l') */}
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/80 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex items-center gap-1" title="绿柱=巡检/实测正常，黄柱=响应偏慢，红柱=超时或异常">
                {strip.split("").map((ch, idx) => (
                  <span
                    key={idx}
                    title={
                      ch === "o"
                        ? "自动巡检正常"
                        : ch === "l"
                          ? "真实对话实测正常"
                          : ch === "s"
                            ? "响应偏慢"
                            : ch === "x" || ch === "e"
                              ? "请求失败或超时"
                              : "待巡检"
                    }
                    className={`h-3.5 w-1.5 rounded-full ${
                      ch === "o"
                        ? "bg-emerald-500"
                        : ch === "l"
                          ? "bg-emerald-400"
                          : ch === "s"
                            ? "bg-amber-500"
                            : ch === "x" || ch === "e"
                              ? "bg-rose-500"
                              : "bg-slate-200 dark:bg-slate-700"
                    }`}
                  />
                ))}
              </div>
              <span className="text-[11.5px] font-bold tnum text-slate-700 dark:text-slate-200 whitespace-nowrap">
                {hbPct != null ? `${hbPct}%` : "待采样"}
                <span className="ml-1 font-normal text-slate-500">
                  {hbValidChars.length > 0 ? `近 12 次心跳 (${hbOkCount}/${hbValidChars.length})` : "近 12 次心跳"}
                </span>
              </span>
            </div>

            {/* 3 Clean Horizontal Metrics (Zero Self-Contradiction!) */}
            <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-3 tnum">
              <div className="min-w-0 rounded-lg border border-slate-100 bg-slate-50/70 p-2.5 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[10.5px] text-slate-500">近 30 天在线</div>
                <div className="mt-0.5 text-[14px] font-extrabold text-emerald-700 dark:text-emerald-400">
                  {station.uptime30d != null ? `${Math.round(station.uptime30d)}%` : "累积中"}
                </div>
                <div className="text-[10.5px] text-slate-400">
                  {totalChecks > 0 ? `${okChecks}/${totalChecks} 次正常` : "定时巡检中"}
                </div>
              </div>

              <div className="min-w-0 rounded-lg border border-slate-100 bg-slate-50/70 p-2.5 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[10.5px] text-slate-500">对话 / 接口速度</div>
                <div className="mt-0.5 text-[14px] font-extrabold text-slate-900 dark:text-white">
                  {latestVerification?.tps
                    ? `${latestVerification.tps} 字/秒`
                    : (station.verifTtftMs ?? latestVerification?.ttftMs ?? station.medianMs)
                      ? fmtSecZh(station.verifTtftMs ?? latestVerification?.ttftMs ?? station.medianMs)
                      : "待测"}
                </div>
                <div className="text-[10.5px] text-slate-400">
                  {(station.verifTtftMs ?? latestVerification?.ttftMs)
                    ? `首字 ${fmtSecZh(station.verifTtftMs ?? latestVerification?.ttftMs)}`
                    : "接口中位响应"}
                </div>
              </div>

              <div className="col-span-2 min-w-0 rounded-lg border border-slate-100 bg-slate-50/70 p-2.5 sm:col-span-1 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[10.5px] text-slate-500">核验与用户评价</div>
                <div className="mt-0.5 text-[12px] leading-snug font-extrabold text-slate-900 dark:text-white">
                  {isWarn ? (
                    <span className="text-rose-600 dark:text-rose-400">实测异常预警</span>
                  ) : isProbed ? (
                    reviewSummary.count > 0 ? (
                      <span className="text-emerald-700 dark:text-emerald-400">
                        已实测通过 · ★ {reviewSummary.avg}
                      </span>
                    ) : (
                      <span className="text-emerald-700 dark:text-emerald-400">
                        已实测通过 · 暂缺评价
                      </span>
                    )
                  ) : reviewSummary.count > 0 ? (
                    <span>★ {reviewSummary.avg}（待人工实测）</span>
                  ) : (
                    <span>公开巡检 · 暂缺评价</span>
                  )}
                </div>
                <div className="mt-0.5 text-[10.5px] text-slate-400">
                  站内评价 {reviewSummary.count} 条
                  {latestVerification?.cacheHitRate != null && ` · 缓存 ${Math.round(latestVerification.cacheHitRate * 100)}%`}
                </div>
              </div>
            </div>
          </div>

          {/* Progressive-Disclosure 7-Dim Evaluation (L1 compact highlights -> L2 click to expand bars) */}
          {station.dims.length > 0 && (() => {
            const normalizedDims = station.dims.map((d) => ({
              ...d,
              displayLabel: d.key === "reputation" || d.label.includes("口碑") ? "系统口碑" : d.label,
            }));
            const sortedDims = [...normalizedDims].sort((a, b) => b.score - a.score);
            const bestDim = sortedDims[0];
            const worstDim = sortedDims[sortedDims.length - 1];
            return (
              <details className="group rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/35">
                <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span className="font-bold text-slate-700 dark:text-slate-200">7 维算法评估</span>
                    {bestDim && (
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 tnum">
                        最强 {bestDim.displayLabel} {Math.round(bestDim.score)}
                      </span>
                    )}
                    {worstDim && worstDim.key !== bestDim?.key && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tnum ${
                          worstDim.score < 60
                            ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                            : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        短板 {worstDim.displayLabel} {Math.round(worstDim.score)}
                      </span>
                    )}
                  </div>
                  <span className="inline-flex items-center gap-1 font-semibold text-blue-600 dark:text-blue-400">
                    <span>展开 7 维细分</span>
                    <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
                  </span>
                </summary>
                <div className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-slate-200/70 pt-2 sm:grid-cols-3 tnum dark:border-slate-800">
                  {normalizedDims.map((d) => (
                    <div
                      key={d.key}
                      className="text-[11px]"
                      title={
                        d.key === "reputation" || d.label.includes("口碑")
                          ? `基于全网热度与外部实测计算的客观口碑分（站内用户评价当前为 ${reviewSummary.count} 条）`
                          : d.note
                      }
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-medium text-slate-600 dark:text-slate-300">{d.displayLabel}</span>
                        <span className="font-bold text-slate-800 dark:text-slate-100">{Math.round(d.score)}</span>
                      </div>
                      <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                        <div
                          className={`h-full rounded-full ${
                            d.score >= 85 ? "bg-emerald-500" : d.score >= 60 ? "bg-blue-500" : "bg-amber-500"
                          }`}
                          style={{ width: `${Math.max(4, Math.min(100, d.score))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            );
          })()}

          {/* High-Density Multi-Layer Evidence & Runtime Proof Panel (L0-L4 surface facts) */}
          <div className="rounded-lg border border-slate-100 bg-slate-50/55 px-3 py-2 text-[11px] space-y-2 dark:border-slate-800 dark:bg-slate-950/30">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="font-bold text-slate-700 dark:text-slate-200">多层次证据与运行底细</span>
              <button
                type="button"
                onClick={() => {
                  setDevTechOpen(true);
                  const el = document.getElementById("dev-tech-dossier");
                  if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                完整线路/外评/公告 ↓
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1 tnum">
              {eng.system && (
                <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700">
                  {eng.system}{eng.version ? ` ${eng.version}` : ""}
                </span>
              )}
              {(inf.cdn || inf.countryLabel) && (
                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10.5px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                  {[inf.cdn, inf.countryLabel].filter(Boolean).join(" · ")}
                </span>
              )}
              {typeof inf.tlsDays === "number" && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  TLS 剩{inf.tlsDays}天
                </span>
              )}
              {statusPage && (
                <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                  L2状态页{statusPage.uptime24h != null ? ` ${statusPage.uptime24h}%` : statusPage.monitorCount ? ` ${statusPage.monitorCount}节点` : ""}
                </span>
              )}
              {observations?.summary?.hasL1 && (
                <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                  L1后登录 {observations.summary.channelsCount} 通道
                </span>
              )}
              {observations?.publicTelemetry?.dailyAvgTokens != null && (
                <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                  日均 {Math.round(observations.publicTelemetry.dailyAvgTokens / 1e8) / 10}B Token
                </span>
              )}
              {cluster && cluster.count && cluster.count >= 2 && (
                <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                  同源集群 {cluster.count} 站
                </span>
              )}
            </div>

            {recentHealthDays.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-white/85 px-2 py-1 dark:bg-slate-900/70 tnum">
                <span className="text-[10px] font-semibold text-slate-500">近 {Math.min(7, recentHealthDays.length)} 天巡检沉淀</span>
                <div className="flex items-center gap-1">
                  {recentHealthDays.slice(-7).map((hd) => {
                    const rate = hd.checksTotal > 0 ? Math.round((hd.checksOk / hd.checksTotal) * 100) : null;
                    return (
                      <span
                        key={hd.dayUtc}
                        title={`${hd.dayUtc}: ${hd.checksOk}/${hd.checksTotal} 正常${hd.p50Ms != null ? ` · 中位 ${hd.p50Ms}ms` : ""}`}
                        className={`rounded px-1 py-0.5 text-[9.5px] font-bold ${
                          rate == null
                            ? "bg-slate-100 text-slate-400 dark:bg-slate-800"
                            : rate >= 95
                              ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : rate >= 75
                                ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                                : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                        }`}
                      >
                        {hd.dayUtc.slice(5)} {rate != null ? `${rate}%` : "—"}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {verifList.length > 0 && (
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 tnum">
                {verifList.slice(0, 2).map((v, idx) => {
                  const ok = ["authentic", "verified_live", "pass"].includes((v.verdict || "").toLowerCase());
                  const bad = ["fake", "downgraded", "suspect"].includes((v.verdict || "").toLowerCase());
                  return (
                    <div
                      key={`${v.sourceName}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-md border border-slate-200/75 bg-white px-2 py-1 dark:border-slate-800 dark:bg-slate-900"
                    >
                      <div className="min-w-0 truncate">
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          {verifSrcLabels[v.sourceName] || v.sourceName}
                        </span>
                        {v.modelSlug && (
                          <span className="ml-1 font-mono text-[10px] text-slate-400">{v.modelSlug}</span>
                        )}
                      </div>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          bad
                            ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                            : ok
                              ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        {v.iqPassed != null && v.iqTotal != null
                          ? `IQ ${v.iqPassed}/${v.iqTotal}`
                          : v.uptime24h != null
                            ? `${Math.round(v.uptime24h)}%`
                            : v.ttftMs != null
                              ? `${fmtSecZh(v.ttftMs)}`
                              : v.tier}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {sup.noticeExcerpt && (
              <p className="line-clamp-2 text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-slate-700 dark:text-slate-200">站内公告：</span>
                {sup.noticeExcerpt}
              </p>
            )}
          </div>
        </section>

        {/* Card 2: Price, Perks/Payments & Live Group Simulator */}
        <section className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900">
          <div className="min-w-0">
            <div className="flex items-start sm:items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-[15px] font-extrabold text-slate-900 dark:text-white">
                  {fmtDiscountZh(station.offPct)}
                  {station.cheaperPct != null && (
                    <span className="ml-2 inline-block text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      比全网 {Math.round(station.cheaperPct)}% 同行便宜
                    </span>
                  )}
                </h2>
                <p className="text-[11px] text-slate-500">主力模型参考月费与按量单价（每百万 Token 输入 / 输出）</p>
              </div>
              <button
                type="button"
                onClick={() => setTab("quotes")}
                className="shrink-0 text-xs font-bold text-blue-600 hover:underline whitespace-nowrap"
              >
                全部 {station.modelCount} 款 ↓
              </button>
            </div>

            {/* Beginner-Friendly Perks & Translated Payment Strip (RMB-only, zero bare $) */}
            <div className="mt-2 rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-2 text-xs space-y-1 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-slate-500">充值方式：</span>
                {payChips.length > 0 ? (
                  payChips.map((p) => (
                    <span
                      key={p}
                      className="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                    >
                      {p}
                    </span>
                  ))
                ) : (
                  <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                    建议进官网充值页确认是否支持微信/支付宝
                  </span>
                )}
              </div>
              {(trialBonusCny != null || station.hasFree || onb.checkinEnabled || minTopupText || cap.mainlandIpBlock || bil.quotaExpireEnabled) && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {trialBonusCny != null && (
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      新人体验金约 ¥{trialBonusCny}
                    </span>
                  )}
                  {trialBonusCny == null && station.hasFree && (
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      含免费试用模型或体验金
                    </span>
                  )}
                  {onb.checkinEnabled && (
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      每日签到送额度
                    </span>
                  )}
                  {minTopupText && (
                    <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      最低起充 {minTopupText}
                    </span>
                  )}
                  {cap.mainlandIpBlock && (
                    <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[11px] font-bold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                      需开启代理访问
                    </span>
                  )}
                  {bil.quotaExpireEnabled && (
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-bold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                      额度有有效期{bil.quotaExpireDays ? `（${bil.quotaExpireDays}天）` : ""}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Mobile Flagship Quote Cards (< sm, zero horizontal scroll) */}
            <div className="mt-3 space-y-2 sm:hidden tnum">
              {orderedFlagshipQuotes.map((q) => {
                const isSelectedTarget =
                  Boolean(urlModelParam) &&
                  (q.modelSlug.toLowerCase() === urlModelParam.toLowerCase() ||
                    q.canonical.toLowerCase() === urlModelParam.toLowerCase());
                const mon = q.monthlyCny != null ? q.monthlyCny * ratioScale : null;
                const pi = q.inputCny != null ? q.inputCny * ratioScale : null;
                const po = q.outputCny != null ? q.outputCny * ratioScale : null;
                const effSavings = calcSimulatedSavingsPct(q.monthlyCny, q.savingsPct, mon);
                const qRawName =
                  "rawModelName" in q && typeof (q as Record<string, unknown>).rawModelName === "string"
                    ? String((q as Record<string, unknown>).rawModelName)
                    : null;
                const copyModelId = qRawName || q.canonical;
                const isAliasDiff =
                  Boolean(qRawName) && qRawName!.toLowerCase() !== q.canonical.toLowerCase();
                const copyKey = `fg:${q.modelSlug}`;
                const priceColorCls =
                  passport?.rateGrade === "L-D" && mon !== 0
                    ? "text-slate-400 dark:text-slate-500"
                    : passport?.rateGrade === "L-A" && mon !== 0
                      ? "text-emerald-700 dark:text-emerald-400"
                      : passport?.rateGrade === "L-B" && mon !== 0
                        ? "text-blue-700 dark:text-blue-400"
                        : passport?.rateGrade === "L-C" && mon !== 0
                          ? "text-slate-500 dark:text-slate-400"
                          : station.priceZone === "extreme-low-risk"
                            ? "text-amber-700 dark:text-amber-400"
                            : "text-slate-900 dark:text-slate-100";
                return (
                  <div
                    key={q.modelSlug}
                    className={`rounded-xl border p-2.5 text-xs ${
                      isSelectedTarget
                        ? "border-blue-300 bg-blue-50/45 dark:border-blue-800 dark:bg-blue-950/30"
                        : "border-slate-100 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/40"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1">
                          <Link
                            href={`/model/${encodeURIComponent(q.modelSlug)}`}
                            className="font-mono font-semibold text-slate-800 hover:text-blue-600 break-all dark:text-slate-200"
                          >
                            {q.canonical}
                          </Link>
                          {renderModelKeyBadge(q.modelSlug, q.canonical)}
                          <button
                            type="button"
                            onClick={() => void handleCopyModelId(copyKey, copyModelId)}
                            className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium leading-tight transition-colors ${
                              copiedIdx === copyKey
                                ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : isAliasDiff
                                  ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                                  : "border-slate-200 bg-white text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
                            }`}
                          >
                            {copiedIdx === copyKey ? (
                              <>
                                <Check className="h-2.5 w-2.5" /> 已复制
                              </>
                            ) : isAliasDiff ? (
                              <>
                                <span className="max-w-[110px] truncate">{copyModelId}</span>
                                <Copy className="h-2.5 w-2.5 shrink-0" />
                              </>
                            ) : (
                              <>
                                <Copy className="h-2.5 w-2.5" /> 复制
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className={`font-extrabold whitespace-nowrap ${priceColorCls}`}>
                          {passport?.rateGrade === "L-D" && mon !== 0
                            ? "—"
                            : mon != null
                              ? `${passport?.rateGrade === "L-A" ? "" : passport?.rateGrade === "L-C" ? "~" : "≈"}${fmtMoney(mon)}/月`
                              : "—"}
                        </div>
                      </div>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                        <span>
                          {passport?.rateGrade === "L-D" && mon !== 0 ? "— / —" : `${fmtMoney(pi)} / ${fmtMoney(po)}`}
                        </span>
                        {station.priceZone === "extreme-low-risk" && mon !== 0 ? (
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-300/80 dark:bg-amber-950/60 dark:text-amber-300">
                            极低价·需核实
                          </span>
                        ) : (
                          effSavings != null && (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                effSavings >= 0
                                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                  : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                              }`}
                            >
                              {mon === 0 ? "免费" : effSavings >= 0 ? `省${effSavings}%` : `高${-effSavings}%`}
                            </span>
                          )
                        )}
                      </div>
                      <div className="inline-flex shrink-0 items-center gap-1.5">
                        <Link
                          href={buildSiteSetupHref(q.modelSlug, copyModelId)}
                          className="rounded-md border border-emerald-200/85 bg-emerald-50/80 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                        >
                          配端
                        </Link>
                        <Link
                          href={buildSitePlaygroundHref(q.modelSlug)}
                          className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                        >
                          实测
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}
              {flagshipQuotes.length === 0 && (
                <div className="py-5 text-center text-xs text-slate-400">
                  暂无主力旗舰标准报价，请查看下方完整价目表。
                </div>
              )}
            </div>

            {/* Desktop Flagship Quotes Table (>= sm, untouched) */}
            <div className="mt-3 hidden sm:block overflow-x-auto">
              <table className="w-full text-xs tnum">
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {orderedFlagshipQuotes.map((q) => {
                    const isSelectedTarget =
                      Boolean(urlModelParam) &&
                      (q.modelSlug.toLowerCase() === urlModelParam.toLowerCase() ||
                        q.canonical.toLowerCase() === urlModelParam.toLowerCase());
                    const mon = q.monthlyCny != null ? q.monthlyCny * ratioScale : null;
                    const pi = q.inputCny != null ? q.inputCny * ratioScale : null;
                    const po = q.outputCny != null ? q.outputCny * ratioScale : null;
                    const effSavings = calcSimulatedSavingsPct(q.monthlyCny, q.savingsPct, mon);
                    const qRawName =
                      "rawModelName" in q && typeof (q as Record<string, unknown>).rawModelName === "string"
                        ? String((q as Record<string, unknown>).rawModelName)
                        : null;
                    const copyModelId = qRawName || q.canonical;
                    const isAliasDiff =
                      Boolean(qRawName) && qRawName!.toLowerCase() !== q.canonical.toLowerCase();
                    const copyKey = `fg:${q.modelSlug}`;
                    return (
                      <tr
                        key={q.modelSlug}
                        className={isSelectedTarget ? "bg-blue-50/45 dark:bg-blue-950/25" : undefined}
                      >
                        <td className="py-2 pr-2 font-mono font-semibold text-slate-800 dark:text-slate-200">
                          <div className="flex flex-wrap items-center gap-1">
                            {isSelectedTarget && (
                              <span className="rounded bg-blue-600 px-1 py-[1px] font-sans text-[9.5px] font-bold text-white">
                                当前选中
                              </span>
                            )}
                            <Link href={`/model/${encodeURIComponent(q.modelSlug)}`} className="hover:text-blue-600">
                              {q.canonical}
                            </Link>
                            {renderModelKeyBadge(q.modelSlug, q.canonical)}
                            {renderModelPerfBadge(q.modelSlug, q.canonical)}
                            <button
                              type="button"
                              onClick={() => void handleCopyModelId(copyKey, copyModelId)}
                              title={
                                isAliasDiff
                                  ? `原站调用名与标准名不同：${copyModelId}（点击复制）`
                                  : `点击一键复制调用名：${copyModelId}`
                              }
                              className={`inline-flex items-center gap-0.5 rounded border px-1 py-[1px] font-mono text-[9.5px] font-medium leading-tight transition-colors ${
                                copiedIdx === copyKey
                                  ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                  : isAliasDiff
                                    ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                                    : "border-slate-200 bg-slate-50 text-slate-500 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
                              }`}
                            >
                              {copiedIdx === copyKey ? (
                                <>
                                  <Check className="h-2.5 w-2.5" /> 已复制
                                </>
                              ) : isAliasDiff ? (
                                <>
                                  <span className="max-w-[115px] truncate">{copyModelId}</span>
                                  <Copy className="h-2.5 w-2.5 shrink-0" />
                                </>
                              ) : (
                                <Copy className="h-2.5 w-2.5" />
                              )}
                            </button>
                          </div>
                        </td>
                        <td
                          className={`py-2 px-2 text-right font-extrabold whitespace-nowrap ${
                            passport?.rateGrade === "L-D" && mon !== 0
                              ? "text-slate-400 dark:text-slate-500"
                              : passport?.rateGrade === "L-A" && mon !== 0
                                ? "text-emerald-700 dark:text-emerald-400"
                                : passport?.rateGrade === "L-B" && mon !== 0
                                  ? "text-blue-700 dark:text-blue-400"
                                  : passport?.rateGrade === "L-C" && mon !== 0
                                    ? "text-slate-500 dark:text-slate-400"
                                    : station.priceZone === "extreme-low-risk"
                                      ? "text-amber-700 dark:text-amber-400"
                                      : "text-slate-900 dark:text-slate-100"
                          }`}
                          title={
                            passport?.rateGrade === "L-D" && mon !== 0
                              ? "充值系数未知或疑似出厂默认 7.3，拒绝误导折算人民币"
                              : passport?.rateGrade === "L-A"
                                ? "已核实实付汇率"
                                : passport?.rateGrade === "L-B"
                                  ? "公告/多源交叉确认汇率"
                                  : passport?.rateGrade === "L-C"
                                    ? "站点自报汇率，未实扣核实"
                                    : undefined
                          }
                        >
                          {passport?.rateGrade === "L-D" && mon !== 0
                            ? "—"
                            : mon != null
                              ? `${passport?.rateGrade === "L-A" ? "" : passport?.rateGrade === "L-C" ? "~" : "≈"}${fmtMoney(mon)}/月`
                              : "—"}
                        </td>
                        <td
                          className="py-2 px-2 text-right text-slate-500 whitespace-nowrap"
                          title={
                            passport?.rateGrade === "L-D" && mon !== 0
                              ? "充值系数未知或疑似出厂默认 7.3，拒绝误导折算人民币"
                              : undefined
                          }
                        >
                          {passport?.rateGrade === "L-D" && mon !== 0 ? "— / —" : `${fmtMoney(pi)} / ${fmtMoney(po)}`}
                        </td>
                        <td className="py-2 pl-2 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1">
                            {station.priceZone === "extreme-low-risk" && mon !== 0 ? (
                              <span
                                className="rounded bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-800 ring-1 ring-amber-300/80 dark:bg-amber-950/60 dark:text-amber-300"
                                title={PRICE_ZONE_META["extreme-low-risk"].description}
                              >
                                极低价·需核实
                              </span>
                            ) : (
                              effSavings != null && (
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10.5px] font-bold ${
                                    effSavings >= 0
                                      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                      : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                                  }`}
                                >
                                  {mon === 0 ? "免费" : effSavings >= 0 ? `省${effSavings}%` : `高${-effSavings}%`}
                                </span>
                              )
                            )}
                            <Link
                              href={buildSiteSetupHref(q.modelSlug, copyModelId)}
                              title={`带入 ${station.name} + ${copyModelId} 去 10 秒配置中心`}
                              className="rounded border border-emerald-200/85 bg-emerald-50/70 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                            >
                              配
                            </Link>
                            <Link
                              href={buildSitePlaygroundHref(q.modelSlug)}
                              title={`在 L1 免费实测沙盒测试 ${q.canonical}`}
                              className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                            >
                              测
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {flagshipQuotes.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-400">
                        暂无主力旗舰标准报价，请查看下方完整价目表。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Interactive Group Simulator (strictly matched by selectedGroupName === g.name) */}
          {station.groups.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3 dark:border-slate-800">
              <span className="text-[11.5px] font-semibold text-slate-500">切换渠道分组试算：</span>
              <button
                type="button"
                onClick={() => setSelectedGroupName(null)}
                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                  selectedGroupName === null
                    ? "bg-slate-900 text-white dark:bg-blue-600"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                默认常规价
              </button>
              {station.groups.slice(0, 6).map((g) => (
                <button
                  key={g.name}
                  type="button"
                  onClick={() => setSelectedGroupName(g.name)}
                  className={`max-w-full truncate rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                    selectedGroupName === g.name
                      ? "bg-blue-600 text-white"
                      : g.caveats.length > 0
                        ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                  title={g.desc || g.caveats.join("；")}
                >
                  {g.name} ×{g.ratio}
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* 3 Clean Main Data Tabs (Free In-App Model Plaza elevated directly below compact strips) */}
      <div id="site-quotes-section" className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-1 overflow-x-auto rp-no-scrollbar border-b border-slate-200 px-3 sm:px-4 pt-2 dark:border-slate-800">
          {[
            ["quotes", `站内模型广场 & 报价 (${station.modelCount})`],
            ["history", "历史走势与同行对比"],
            ["setup", `站内用户评价 (${reviewSummary.count})`],
          ].map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k as "quotes" | "history" | "setup")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-3 sm:px-4 py-2.5 text-[13px] sm:text-sm font-bold transition-colors ${
                tab === k
                  ? "border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400"
                  : "border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        {/* Tab 1: Paginated Model Quote Table */}
        {tab === "quotes" && (
          <div className="p-4">
            {(bil.modelPlazaQuotaDisplay ||
              (station.topupNote && /配额|未改|发卡|套餐/.test(station.topupNote)) ||
              isStaleSnapshot) && (
              <div className="mb-3 flex items-start gap-2 rounded-xl border border-amber-200/80 bg-amber-50/75 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="space-y-0.5 leading-relaxed">
                  {bil.modelPlazaQuotaDisplay && (
                    <div className="font-semibold">
                      原站已开启「配额 (×100)」显示模式（例如原站显示 0.2 配额/次 = 0.002 站内账面单位/次），下表已统一折算为人民币单价。
                    </div>
                  )}
                  {station.topupNote && /配额|未改|发卡|套餐/.test(station.topupNote) && (
                    <div>计价口径说明：{station.topupNote}</div>
                  )}
                  {isStaleSnapshot && (
                    <div>当前快照距今已超 48 小时，点击右侧「实时核对官网最新价」可秒级直连该站公开接口复核最新价格。</div>
                  )}
                </div>
              </div>
            )}

            <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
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
                    className="min-h-[38px] sm:min-h-0 w-full sm:w-72 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                {urlModelParam && (
                  <button
                    type="button"
                    onClick={() => {
                      setQSearch(qSearch.toLowerCase() === urlModelParam.toLowerCase() ? "" : urlModelParam);
                      setQPage(1);
                    }}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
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
                  className="min-h-[38px] sm:min-h-0 w-full sm:w-auto rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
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
                  className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50/80 px-2.5 py-1.5 text-xs font-bold text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-60 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${liveChecking ? "animate-spin" : ""}`} />
                  {liveChecking ? "直连官网核对中…" : "实时核对官网最新价"}
                </button>
                {quotesQ.data && (
                  <span className="text-xs text-slate-500 tnum">
                    共 {quotesQ.data.pagination.total} 条报价 · 第 {quotesQ.data.pagination.page}/{quotesQ.data.pagination.totalPages} 页
                  </span>
                )}
              </div>
            </div>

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
                      <span className="font-bold">原站开启「配额 (×100)」显示</span>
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
                            <span className="font-bold text-rose-700 dark:text-rose-400">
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
                          {renderModelKeyBadge(r.model_slug, r.canonical)}
                          {renderModelPerfBadge(r.model_slug, r.canonical)}
                          {isAliasDiff && (
                            <div className="inline-flex max-w-full items-center rounded border border-amber-300/90 bg-amber-50/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-800 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-300">
                              <span className="truncate">改名/前缀: {copyModelId}</span>
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-[13.5px] font-extrabold whitespace-nowrap text-rose-700 dark:text-rose-400">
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
                        href={buildSiteSetupHref(r.model_slug, copyModelId)}
                        className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-lg border border-emerald-200/90 bg-emerald-50/80 px-2 py-1 text-[11px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/55 dark:text-emerald-300"
                      >
                        <Wrench className="h-3 w-3 shrink-0" /> 配端
                      </Link>
                      <Link
                        href={buildSitePlaygroundHref(r.model_slug)}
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
                  <div>当前筛选条件下暂无匹配模型报价</div>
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
                    <th className="px-3 py-2 text-right">估算月费</th>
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
                            {renderModelKeyBadge(r.model_slug, r.canonical)}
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
                        <td className="px-3 py-2.5 text-right font-extrabold whitespace-nowrap text-rose-700 dark:text-rose-400">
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
                              href={buildSiteSetupHref(r.model_slug, copyModelId)}
                              className="inline-flex items-center gap-0.5 rounded-md border border-emerald-200/90 bg-emerald-50/75 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/55 dark:text-emerald-300"
                              title={`带入 ${station.name} + ${copyModelId}，10 秒复制客户端配置`}
                            >
                              <Wrench className="h-2.5 w-2.5" /> 配客户端
                            </Link>
                            <Link
                              href={buildSitePlaygroundHref(r.model_slug)}
                              className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                              title={`在 L1 免费实测沙盒测试 ${r.canonical}`}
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
                        <div>当前筛选条件下暂无匹配模型报价</div>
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
        )}

        {/* Tab 2: History & Peers */}
        {tab === "history" && (
          <div className="space-y-5 p-4 sm:p-5">
            {historyQ.isLoading && <div className="py-8 text-center text-xs text-slate-400">加载历史走势与同行对比…</div>}
            {historyQ.data && (
              <>
                <SiteHistoryCharts history={historyQ.data} />

                <div>
                  <h3 className="text-sm font-bold">同级别同行横向对比</h3>
                  {/* Mobile Peer Cards (< sm) */}
                  <div className="mt-2 space-y-2 sm:hidden tnum">
                    {historyQ.data.peers.map((p) => {
                      const pToken =
                        "siteToken" in p && typeof p.siteToken === "string" ? p.siteToken : undefined;
                      const pHref = pToken
                        ? `/s/${encodeURIComponent(pToken)}`
                        : `/site/${encodeURIComponent(p.domain)}`;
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
                            <span className="shrink-0 rounded-md bg-slate-900 px-2 py-0.5 font-bold text-white dark:bg-blue-600">
                              {p.grade} {p.score.toFixed(1)}
                            </span>
                          </div>
                          <div className="mt-2 grid grid-cols-3 gap-2 rounded-lg bg-white px-2.5 py-1.5 text-[11px] dark:bg-slate-900">
                            <div className="min-w-0">
                              <div className="text-[10px] text-slate-400">相对官网价</div>
                              <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                                {fmtDiscountZh(p.off_pct)}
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
                          const pHref = pToken
                            ? `/s/${encodeURIComponent(pToken)}`
                            : `/site/${encodeURIComponent(p.domain)}`;
                          return (
                            <tr key={pToken || p.domain}>
                              <td className="py-2.5 pr-3 font-semibold">
                                <Link href={pHref} className="text-blue-600 hover:underline">
                                  {p.name}
                                </Link>
                                <span className="ml-1.5 font-mono text-[11px] text-slate-400">{p.domain}</span>
                              </td>
                              <td className="px-3 py-2.5 font-bold">
                                {p.grade} {p.score.toFixed(1)}
                              </td>
                              <td className="px-3 py-2.5">{fmtDiscountZh(p.off_pct)}</td>
                              <td className="px-3 py-2.5 text-emerald-700 dark:text-emerald-400">
                                {p.uptime_30d != null ? `${Math.round(p.uptime_30d)}%` : "—"}
                                {p.median_ms ? ` · ${fmtSecZh(p.median_ms)}` : ""}
                              </td>
                              <td className="px-3 py-2.5 text-slate-500">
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
          </div>
        )}

        {/* Tab 3: Real D1 User Reviews */}
        {tab === "setup" && (
          <div className="grid grid-cols-1 gap-6 p-4 sm:p-5 lg:grid-cols-2">
            <div className="min-w-0 space-y-3">
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-bold">
                  <MessageSquare className="h-4 w-4 text-blue-600" /> 发布我的真实使用评价
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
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
        )}
      </div>

      {/* Hidden Costs Analysis Card (identical rules for BOTH self-operated & third-party) */}
      <section className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setHiddenCostsOverride(!isHiddenCostsOpen)}
          aria-expanded={isHiddenCostsOpen}
          className="flex w-full items-center justify-between gap-3 px-4 py-3 sm:px-5 sm:py-3.5 text-left transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="text-sm font-bold text-slate-900 dark:text-white">隐性成本分析</span>
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-semibold tnum ${
                hiddenCosts.retryRiskLevel === "low"
                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                  : hiddenCosts.retryRiskLevel === "high"
                    ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                    : "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
              }`}
            >
              停服风险：{hiddenCosts.retryLabel}
            </span>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 tnum dark:bg-slate-800 dark:text-slate-300">
              账单透明 ★{hiddenCosts.billingStars}/5
            </span>
            {!isHiddenCostsOpen && (
              <span className="hidden sm:inline text-[11.5px] text-slate-400">
                点击展开首字体验、账单口径与合规支持拆解
              </span>
            )}
          </div>
          {isHiddenCostsOpen ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          )}
        </button>

        {isHiddenCostsOpen && (
          <div className="border-t border-slate-100 px-4 py-3.5 sm:px-5 sm:py-4 dark:border-slate-800">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 tnum">
              {/* 1. Downtime & Retry Risk */}
              <div className="rounded-xl border border-slate-100 bg-slate-50/75 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[11px] font-semibold text-slate-500">停服与重试风险</div>
                <div
                  className={`mt-1 text-[13.5px] font-bold ${
                    hiddenCosts.retryRiskLevel === "low"
                      ? "text-emerald-700 dark:text-emerald-400"
                      : hiddenCosts.retryRiskLevel === "high"
                        ? "text-rose-700 dark:text-rose-400"
                        : hiddenCosts.retryRiskLevel === "medium"
                          ? "text-amber-700 dark:text-amber-300"
                          : "text-slate-700 dark:text-slate-200"
                  }`}
                >
                  {hiddenCosts.retryLabel}
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  {hiddenCosts.downtimeHoursMonth != null
                    ? `按 720h/月估算不可用时长，高频生产建议关注 ≥ 99% 在线率`
                    : "探活样本仍在累积，建议先小额试跑"}
                </div>
              </div>

              {/* 2. TTFT Experience */}
              <div className="rounded-xl border border-slate-100 bg-slate-50/75 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[11px] font-semibold text-slate-500">首字等待体验 (TTFT)</div>
                <div
                  className={`mt-1 text-[13.5px] font-bold ${
                    hiddenCosts.ttftGrade === "fast"
                      ? "text-emerald-700 dark:text-emerald-400"
                      : hiddenCosts.ttftGrade === "slow"
                        ? "text-amber-700 dark:text-amber-300"
                        : "text-slate-800 dark:text-slate-100"
                  }`}
                >
                  {hiddenCosts.ttftLabel}
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  {hiddenCosts.ttftGrade === "slow"
                    ? "首字超过 1.5s，对话或 IDE 补全可能感到等待延迟"
                    : "基于平台同源探活或实测首字响应计算"}
                </div>
              </div>

              {/* 3. Billing Transparency */}
              <div className="rounded-xl border border-slate-100 bg-slate-50/75 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[11px] font-semibold text-slate-500">账单与计费透明度</div>
                <div className="mt-1 flex items-center gap-1.5">
                  <span className="text-[13.5px] font-bold text-amber-500">
                    {"★".repeat(hiddenCosts.billingStars)}
                    <span className="text-slate-300 dark:text-slate-700">
                      {"★".repeat(Math.max(0, 5 - hiddenCosts.billingStars))}
                    </span>
                  </span>
                  <span className="text-[12px] font-bold text-slate-700 dark:text-slate-200">
                    {hiddenCosts.billingStars}/5
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  {hiddenCosts.billingLabel}
                </div>
              </div>

              {/* 4. Compliance & Invoicing */}
              <div className="rounded-xl border border-slate-100 bg-slate-50/75 p-3 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="text-[11px] font-semibold text-slate-500">企业合规与开票支持</div>
                {hiddenCosts.complianceKnown ? (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {hiddenCosts.hasInvoice && (
                      <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[11px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                        可开增值税发票
                      </span>
                    )}
                    {hiddenCosts.hasContract && (
                      <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                        支持书面合同
                      </span>
                    )}
                    {hiddenCosts.hasSla && (
                      <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                        含 SLA 文档
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="mt-1 text-[13px] font-bold text-slate-600 dark:text-slate-300">
                    暂未登记开票与对公支持
                  </div>
                )}
                <div className="mt-1 text-[11px] text-slate-400">
                  {hiddenCosts.missingCompliance.length > 0
                    ? hiddenCosts.missingCompliance.join(" · ")
                    : "已登记完整企业采购基础资料，细则以书面协议为准"}
                </div>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>隐性成本模型对平台自营与所有第三方中转站采用完全一致的公开指标，零差异化豁免。</span>
              <Link href="/governance" className="font-medium text-blue-600 hover:underline dark:text-blue-400">
                查看评分与透明治理规则 →
              </Link>
            </div>
          </div>
        )}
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

            <div className="flex flex-wrap items-center gap-2 text-xs tnum">
              <div className="rounded-xl border border-blue-200/75 bg-white/90 px-3 py-1.5 dark:border-blue-900/60 dark:bg-slate-900/80">
                <span className="text-[10.5px] text-slate-400">同源 30 天实测在线</span>
                <div className="font-bold text-emerald-700 dark:text-emerald-400">
                  {station.uptime30d != null
                    ? `${station.uptime30d >= 99.95 ? "100" : Number(station.uptime30d.toFixed(1))}%`
                    : "监测中"}
                </div>
              </div>
              <div className="rounded-xl border border-blue-200/75 bg-white/90 px-3 py-1.5 dark:border-blue-900/60 dark:bg-slate-900/80">
                <span className="text-[10.5px] text-slate-400">同源接口中位响应</span>
                <div className="font-bold text-slate-900 dark:text-white">
                  {station.medianMs != null && station.medianMs > 0 ? fmtSecZh(station.medianMs) : "监测中"}
                </div>
              </div>
            </div>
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
                const altHref = alt.siteToken
                  ? `/s/${encodeURIComponent(alt.siteToken)}`
                  : `/site/${encodeURIComponent(alt.domain)}`;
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
                        <span className="text-[11px] font-semibold text-slate-500">
                          综合分 {alt.score.toFixed(1)}
                        </span>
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
                            {alt.medianMs != null && alt.medianMs > 0 ? fmtSecZh(alt.medianMs) : "—"}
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

      {/* Community Telemetry (top SiteLoginStabilityBanner already surfaces L1/channel/token/spot summaries) */}
      <SiteCommunityTelemetryCard domainParam={siteId} hideObservations />

      {/* Authenticated web snapshot archive: free after login */}
      <div id="site-shots-section" className="space-y-2">
        <SiteShotArchiveCard domainParam={siteId} stationName={station.name} />
      </div>

      {/* Collapsible Beginner 3-Step Onboarding Strip (keeps all GUI/CLI copy cards, without blocking Model Plaza) */}
      <details className="min-w-0 overflow-hidden rounded-xl border border-blue-200/80 bg-gradient-to-br from-blue-50/45 via-white to-white shadow-2xs dark:border-blue-900/50 dark:from-slate-900 dark:via-slate-900 dark:to-slate-900">
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-blue-600 text-white">
              <Sparkles className="h-3 w-3" />
            </span>
            <span className="font-bold text-slate-900 dark:text-white">
              新手 3 步快速上手（买完怎么填进聊天软件 / IDE）
            </span>
            <span className="hidden sm:inline text-[11px] text-slate-500">
              含 Cherry Studio · Claude Code · Cursor 复制配置参数
            </span>
          </div>
          <span className="inline-flex items-center gap-1 rounded-md border border-blue-200/80 bg-white px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300">
            展开图文步骤 <ChevronDown className="h-3 w-3" />
          </span>
        </summary>
        <div className="border-t border-blue-100/80 p-4 sm:p-5 dark:border-blue-900/40">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="flex items-start sm:items-center gap-2 min-w-0">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white">
              <Sparkles className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                新手 3 步快速上手（买完怎么聊起来）
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                不用懂编程！只需复制下面「接口地址」和你在该站后台创建的「API Key」填进聊天软件即可
              </p>
            </div>
          </div>

          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
            <Link
              href={buildSiteSetupHref(primaryModelSlug, primaryRawModel)}
              className="inline-flex min-h-[36px] sm:min-h-0 items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50/85 px-3 py-1.5 text-xs font-bold text-emerald-800 transition-colors hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
            >
              <Wrench className="h-3.5 w-3.5 shrink-0" /> 打开 10 秒完整配置中心 (6款客户端) →
            </Link>
            <div className="grid w-full grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100/80 p-1 text-xs font-bold sm:inline-flex sm:w-auto dark:border-slate-800 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => setSetupClientTab("gui")}
                className={`inline-flex min-h-[36px] sm:min-h-0 items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 whitespace-nowrap transition-colors ${
                  setupClientTab === "gui"
                    ? "bg-white text-blue-600 shadow-xs dark:bg-blue-600 dark:text-white"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">图形化（小白）</span>
                <span className="hidden sm:inline">图形化软件（小白推荐，无需写代码）</span>
              </button>
              <button
                type="button"
                onClick={() => setSetupClientTab("cli")}
                className={`inline-flex min-h-[36px] sm:min-h-0 items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 whitespace-nowrap transition-colors ${
                  setupClientTab === "cli"
                    ? "bg-white text-blue-600 shadow-xs dark:bg-blue-600 dark:text-white"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-300"
                }`}
              >
                <Terminal className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">命令行 / IDE</span>
                <span className="hidden sm:inline">写代码 / 命令行（Claude Code / Cursor）</span>
              </button>
            </div>
          </div>
        </div>

        {setupClientTab === "gui" ? (
          <div className="mt-4 grid grid-cols-1 gap-3.5 lg:grid-cols-3">
            {/* Step 1 */}
            <div className="min-w-0 rounded-xl border border-slate-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-black text-white">
                  1
                </span>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">去官网注册，创建 API Key</h3>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                打开 <strong>{station.name}</strong> 官网注册登录后，在左侧菜单找到{" "}
                <strong>「令牌 / API Key」→「添加令牌」</strong>，生成一串以 <code className="font-mono">sk-</code> 开头的密钥并复制。
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={revealing}
                  onClick={() => void handleOutboundVisit("register")}
                  className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  打开官网拿 Key <ExternalLink className="h-3 w-3" />
                </button>
                <SmartGateActionButton
                  passport={passport}
                  domain={effectiveDomain}
                  siteToken={station.siteToken}
                  name={station.name}
                  compact
                  onOpenPreview={() => appStore.openMiniBrowser(siteId, station.name, station.siteToken)}
                  onOpenCompanion={() => appStore.openMiniBrowser(siteId, station.name, station.siteToken)}
                  onOpenOutbound={() => void handleOutboundVisit("register")}
                />
              </div>
            </div>

            {/* Step 2 */}
            <div className="min-w-0 rounded-xl border border-slate-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-black text-white">
                  2
                </span>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">下载免费聊天软件（免敲代码）</h3>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                电脑或手机安装免费图形客户端 <strong>Cherry Studio</strong> 或 <strong>ChatBox</strong>（界面像微信一样简单）。打开软件里的{" "}
                <strong>「设置 → 模型服务 → 添加自定义服务商（选 OpenAI 兼容）」</strong>。
              </p>
              <div className="mt-3 flex flex-wrap gap-2 text-xs font-semibold">
                <a
                  href="https://cherry-ai.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  下载 Cherry Studio <ExternalLink className="h-3 w-3" />
                </a>
                <a
                  href="https://chatboxai.app"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  下载 ChatBox <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>

            {/* Step 3 */}
            <div className="min-w-0 rounded-xl border border-blue-200 bg-white p-4 dark:border-blue-900/60 dark:bg-slate-950/80">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-xs font-black text-white">
                  3
                </span>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">填进下面 2 个框，立即开聊！</h3>
              </div>

              <div className="mt-2.5 space-y-2 text-xs">
                <div className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-600 dark:text-slate-300">框 ① 接口地址（Base URL）</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={revealing}
                        onClick={() => void handleCopyEndpoint("gui-base", "base")}
                        className="inline-flex items-center gap-1 rounded bg-blue-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-blue-700 disabled:opacity-60"
                      >
                        {copiedIdx === "gui-base" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {copiedIdx === "gui-base" ? "已复制" : "一键复制"}
                      </button>
                      <button
                        type="button"
                        disabled={revealing}
                        onClick={() => void handleCopyEndpoint("gui-base-v1", "v1")}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-600 hover:text-blue-600 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
                        title="部分客户端要求末尾带 /v1，点此复制带 /v1 的完整地址"
                      >
                        {copiedIdx === "gui-base-v1" ? "已复制 /v1" : "带 /v1"}
                      </button>
                    </div>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 min-w-0 font-mono text-[11.5px] font-bold text-slate-800 dark:text-slate-100">
                    <span className="min-w-0 max-w-full truncate">{baseUrl}</span>
                    {showMaskUnlock && (
                      <span className="shrink-0 font-sans text-[10.5px] font-normal text-blue-600 dark:text-blue-400">
                        {authToken ? "（点复制自动解锁完整地址）" : "（登录后点复制解锁完整地址）"}
                      </span>
                    )}
                  </div>
                </div>

                <div className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-600 dark:text-slate-300">框 ② API 密钥（API Key）</span>
                    <button
                      type="button"
                      onClick={() => appStore.openKeyTester(siteId, station.name, resolvedTesterBaseUrl)}
                      className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300"
                    >
                      <ShieldCheck className="h-3 w-3" /> 先测一下通不通
                    </button>
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    粘贴第 1 步复制的 sk-... 令牌，点添加模型即可对话
                  </div>
                </div>
              </div>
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
        </div>
      </details>

      {/* Collapsed-by-Default Advanced Developer & Server Infrastructure Details */}
      <details
        id="dev-tech-dossier"
        open={devTechOpen}
        onToggle={(e) => setDevTechOpen((e.currentTarget as HTMLDetailsElement).open)}
        className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 sm:px-5 sm:py-3.5 text-xs font-bold text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span>开发者与服务器线路底细（高级参数）</span>
            <span className="font-normal text-slate-400">
              包含协议兼容、缓存计费、服务器线路 / TLS / 注册商、多源探针记录与同源运营集群
            </span>
          </div>
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
        </summary>

        <div className="border-t border-slate-100 p-4 space-y-3 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {eng.system && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  网关引擎：{eng.system}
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
                {onb.checkinEnabled && (
                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                    每日签到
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
              {trialBonusCny != null && (
                <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                  新人赠送体验金：约 ¥{trialBonusCny}
                </div>
              )}
            </div>

            {/* Col 2: Payments & Billing */}
            <div className="min-w-0 rounded-xl border border-slate-100 bg-slate-50/70 p-3 space-y-1.5 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="text-[11px] font-bold text-slate-500">支付渠道与资金政策</div>
              <div className="flex flex-wrap gap-1">
                {payChips.length > 0 ? (
                  payChips.map((p) => (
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
              {minTopupText && <div className="text-[11px] text-slate-600 dark:text-slate-300 tnum">最低起充：{minTopupText}</div>}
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
                {mods.image > 0 && <span>· 生图 {mods.image}</span>}
                {mods.video > 0 && <span>· 视频 {mods.video}</span>}
                {mods.audio > 0 && <span>· 语音 {mods.audio}</span>}
                {mods.embedding > 0 && <span>· 向量 {mods.embedding}</span>}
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
                      AS{inf.asn}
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
                        href={
                          sib.startsWith("rp_")
                            ? `/s/${encodeURIComponent(sib)}`
                            : `/site/${encodeURIComponent(sib)}`
                        }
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
        </div>
      </details>

      {/* Clean Bottom Strip when station does not support enterprise invoicing */}
      {!supportsInvoice && (
        <section className="flex min-w-0 flex-wrap items-center justify-between gap-3 overflow-hidden rounded-xl border border-slate-200/90 bg-gradient-to-r from-slate-50 via-white to-indigo-50/45 px-4 py-3.5 sm:px-5 sm:py-4 shadow-xs dark:border-slate-800 dark:from-slate-900 dark:via-slate-900 dark:to-indigo-950/20">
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
