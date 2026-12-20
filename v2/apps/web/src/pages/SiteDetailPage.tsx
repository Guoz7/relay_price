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
  FileCheck2,
  FlaskConical,
  Info,
  KeyRound,
  LayoutGrid,
  List,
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
  resolveModelBrand,
  standardizeGatewayGroup,
  standardizeModelName,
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
import { appStore, isSiteSavedInVault, useAppStore } from "../lib/store";
import { buildSelfOpUrl } from "../lib/utm";
import { usePageSeo } from "../lib/usePageSeo";
import { ChannelTagBadges } from "../components/ChannelTagBadges";
import { SevenGateDetailCard, SevenGateStrip, SmartGateActionButton } from "../components/SevenGateStrip";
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
  const [location] = useLocation();
  const searchStr = useSearch();
  const searchQs = new URLSearchParams(searchStr);
  const urlModelParam = (searchQs.get("model") || "").trim();
  const urlGroupParam = (searchQs.get("group") || "").trim();
  const decodedParam = decodeURIComponent(params.domain || "").trim();
  const rawParam = decodedParam.startsWith("rp_") ? decodedParam : decodedParam.toLowerCase();
  const { compare, siteTokenMap, authToken, vault } = useAppStore();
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
      ? `${seoStationName} (${seoDomain}) 中转站怎么样？价格、稳定性与验真档案 | RelayPrice`
      : `${seoStationName} 中转站怎么样？价格、稳定性与验真档案 | RelayPrice`,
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
  const primaryModelSlug = urlModelParam || primaryFlagship?.modelSlug || "deepseek-v4.1-flash";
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
      {/* Unified SelfApiPage-Aligned Command Header + Necessary First-Hand Bar */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2.5 gap-y-1">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-sm font-black text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900">
              {stationMonogram(station.name, effectiveDomain)}
            </div>
            <h1 className="max-w-full truncate text-[20px] font-semibold leading-tight tracking-tight text-slate-900 sm:text-[22px] dark:text-white">
              {station.name}
            </h1>
            <PartnerTierBadge tier={stationPartnerTier} />
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-medium ${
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
              <span className="font-mono">{effectiveDomain}</span>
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
            <span
              title={unifiedRating.tooltip}
              className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-bold tnum ${
                unifiedRating.tone === "warn"
                  ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                  : unifiedRating.tone === "verified"
                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
              }`}
            >
              {station.grade} · {station.score.toFixed(1)}分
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
          </div>

          <div className="rp-no-scrollbar flex min-w-0 max-w-full flex-nowrap sm:flex-wrap items-center gap-1.5 overflow-x-auto sm:overflow-visible">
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
              onClick={() =>
                appStore.openKeyTester(siteId, station.name, resolvedTesterBaseUrl, {
                  model: primaryModelSlug || undefined,
                  rawModel: primaryRawModel || undefined,
                  group: selectedGroupName || undefined,
                  protocol:
                    primaryModelSlug && primaryModelSlug.toLowerCase().includes("claude") && cap.anthropicApi
                      ? "anthropic"
                      : "openai",
                })
              }
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-slate-900 px-2.5 py-1 sm:py-0.5 text-[11.5px] font-semibold text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              <ShieldCheck className="h-3 w-3 shrink-0" /> 测 Key
            </button>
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
          </div>
        </div>

        {/* Single-Row Two-Side Operational Facts Strip (exact SelfApiPage calm hierarchy) */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl border border-slate-200/80 bg-white px-3.5 py-2 text-[11.5px] text-slate-600 shadow-[0_1px_2px_rgba(15,23,42,0.02)] dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 tnum">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            <button
              type="button"
              onClick={() => setTab("evidence")}
              className="font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
              title="查看近 30 天站级巡检可达率与单模型实测区分"
            >
              30天抓价 {station.uptime30d != null ? `${Math.round(station.uptime30d)}%` : "统计中"}
              {station.medianMs ? ` · 站级响应 ${fmtSecZh(station.medianMs)}` : ""}
            </button>
            {totalChecks > 0 && <span className="text-slate-400">· 近7天 {okChecks}/{totalChecks}</span>}
            {observations?.publicTelemetry?.perf24hSr != null && (
              <span className="text-teal-700 dark:text-teal-300 font-medium">
                · 24h Token遥测 {Math.round(observations.publicTelemetry.perf24hSr * 10) / 10}%
              </span>
            )}
            {passport && (
              <>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <SevenGateStrip passport={passport} compact />
              </>
            )}
            <AuthenticityShieldPill state={shieldState} compact onClick={() => setTab("evidence")} />
            <span className="text-slate-400">· {fmtAgeShort(station.domainAgeDays)} · 更新 {formatRelativeTime(station.fetchedAt)}</span>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-500 dark:text-slate-400">
            <span className="font-semibold text-slate-800 dark:text-slate-100">{fmtDiscountZh(station.offPct)}</span>
            <span>· 支付 {payChips.length > 0 ? payChips.slice(0, 3).join("/") : "见官网"}</span>
            {minTopupText && <span>· 起充 {minTopupText}</span>}
            {trialBonusCny != null ? (
              <span className="font-medium text-emerald-700 dark:text-emerald-400">· 体验金约 ¥{trialBonusCny}</span>
            ) : station.hasFree ? (
              <span className="font-medium text-emerald-700 dark:text-emerald-400">· 含免费模型</span>
            ) : null}
            {onb.checkinEnabled && <span>· 每日签到</span>}
            {onb.registerEnabled === false && <span className="font-semibold text-rose-600">· 暂停注册</span>}
            {cap.mainlandIpBlock && <span className="font-semibold text-rose-600">· 需代理</span>}
            <button
              type="button"
              onClick={() => setTab("dossier")}
              className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
            >
              全量档案/新手教程 →
            </button>
          </div>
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

      {/* Unified Tabbed Workspace (Exact SelfApiPage structure: Tabs -> Toolbar & Alerts FIRST -> 3 Showcase Cards + Full Quotes Table) */}
      <div id="site-quotes-section" className="min-w-0 overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-1 overflow-x-auto rp-no-scrollbar border-b border-slate-200/85 px-3 sm:px-4 pt-1.5 dark:border-slate-800">
          {(
            [
              ["quotes", `模型与报价 (${station.modelCount})`],
              [
                "evidence",
                `实测与稳定性 (${
                  (observations?.summary?.channelsCount ?? 0) +
                  (observations?.spots?.length ?? 0) +
                  verifList.length >
                  0
                    ? `通道${observations?.summary?.channelsCount ?? 0} · 实测${(observations?.spots?.length ?? 0) + verifList.length}`
                    : (observations?.publicTelemetry?.perfByModel?.length ?? 0) > 0
                      ? `Token遥测 ${observations?.publicTelemetry?.perfByModel?.length ?? 0}`
                      : "待实测"
                })`,
              ],
              ["dossier", "站方档案 · 7维 · 3步教程"],
              ["history", `历史走势与评价 (${reviewSummary.count})`],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={"shrink-0 whitespace-nowrap border-b-2 px-3 sm:px-4 py-2 text-[12.5px] sm:text-[13px] font-semibold transition-colors " + (
                tab === k
                  ? "border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400"
                  : "border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
              )}
            >
              {lbl}
            </button>
          ))}
        </div>

        {/* Tab 1: Toolbar FIRST -> Warnings -> 3-Card Flagship Showcase -> Full Searchable Table */}
        {tab === "quotes" && (
          <>
            {/* Row A: Full Coverage Group Filter Pills + View Switch */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/55 px-3.5 py-2 dark:border-slate-800 dark:bg-slate-950/40">
              <div className="rp-no-scrollbar flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto">
                <div className="inline-flex shrink-0 items-center rounded-full border border-slate-200/90 bg-white p-0.5 text-[11px] tnum dark:border-slate-700 dark:bg-slate-900">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedGroupName(null);
                      setQPage(1);
                      setExpandedQuoteKey(null);
                    }}
                    className={"whitespace-nowrap rounded-full px-2.5 py-0.5 font-semibold transition-colors " + (
                      selectedGroupName === null
                        ? "bg-slate-900 text-white dark:bg-blue-600"
                        : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                    )}
                  >
                    全部分组
                  </button>
                  {station.groups.map((g) => (
                    <button
                      key={g.name}
                      type="button"
                      onClick={() => {
                        setSelectedGroupName(selectedGroupName === g.name ? null : g.name);
                        setQPage(1);
                        setExpandedQuoteKey(null);
                      }}
                      title={g.desc || g.caveats.join("；") || g.name}
                      className={"inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 font-medium transition-colors " + (
                        selectedGroupName === g.name
                          ? "bg-blue-600 text-white"
                          : "text-slate-600 hover:text-blue-700 dark:text-slate-300"
                      )}
                    >
                      <span
                        className={"h-1.5 w-1.5 rounded-full " + (
                          selectedGroupName === g.name
                            ? "bg-white"
                            : g.caveats.length > 0
                              ? "bg-amber-500"
                              : "bg-emerald-500"
                        )}
                      />
                      <span>{g.name} ×{g.ratio}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="inline-flex shrink-0 rounded-md bg-slate-100 p-0.5 text-[11px] dark:bg-slate-800/90">
                <button
                  type="button"
                  onClick={() => setQuotesView("showcase")}
                  className={"inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium " + (
                    quotesView === "showcase"
                      ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                  )}
                >
                  <LayoutGrid className="h-3 w-3" /> 精选 + 全表
                </button>
                <button
                  type="button"
                  onClick={() => setQuotesView("table")}
                  className={"inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium " + (
                    quotesView === "table"
                      ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                  )}
                >
                  <List className="h-3 w-3" /> 仅全表
                </button>
              </div>
            </div>

            {/* Row B: Search + Lane + Channel Filter + Live Check + Stale Warning BEFORE Cards & Table */}
            <div className="space-y-2.5 border-b border-slate-100 px-3.5 py-2.5 dark:border-slate-800">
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
                        原站已开启「配额 (×100)」显示模式（例如原站显示 0.2 配额/次 = 0.002 站内账面单位/次），下表已统一折算为人民币单价。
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
            </div>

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
            </div>
          </>
        )}
        {/* Tab 2: Dedicated First-Hand Evidence & L1 Channels */}
        {tab === "evidence" && (
          <div className="space-y-4 p-4 sm:p-5">
            <div id="site-login-stability">
              <SiteLoginStabilityBanner
                data={observations}
                verifications={verifList}
                defaultExpanded
                onOpenKeyTester={() => appStore.openKeyTester(siteId, station.name, resolvedTesterBaseUrl)}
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
            <section className="rounded-xl border border-blue-200/80 bg-gradient-to-br from-blue-50/40 via-white to-white p-4 sm:p-5 dark:border-blue-900/50 dark:from-slate-900 dark:via-slate-900 dark:to-slate-900">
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
            </section>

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
              <section className="rounded-xl border border-slate-200/85 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/35">
                <div className="mb-2.5 flex items-center justify-between text-xs">
                  <h3 className="font-bold text-slate-900 dark:text-white">7 维算法评估细项</h3>
                  <span className="text-[11px] text-slate-400">区分系统客观口碑分与站内用户评论星级</span>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 tnum">
                  {station.dims.map((d) => {
                    const isRep = d.key === "reputation" || d.label.includes("口碑");
                    return (
                      <div key={d.key} className="rounded-lg border border-slate-200/75 bg-white p-2.5 text-xs dark:border-slate-800 dark:bg-slate-900">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-700 dark:text-slate-200">{isRep ? "系统口碑" : d.label}</span>
                          <span className="font-bold text-slate-900 dark:text-white">{Math.round(d.score)}</span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                          <div
                            className={"h-full rounded-full " + (
                              d.score >= 85 ? "bg-emerald-500" : d.score >= 60 ? "bg-blue-500" : "bg-amber-500"
                            )}
                            style={{ width: Math.max(4, Math.min(100, d.score)) + "%" }}
                          />
                        </div>
                        {d.note && <div className="mt-1 text-[10.5px] text-slate-400 line-clamp-1">{d.note}</div>}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            <section className="rounded-xl border border-slate-200/85 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">隐性成本与风险透明度拆解</h3>
                <span className="text-[11px] text-slate-400">账单透明 ★{hiddenCosts.billingStars}/5 · 停服风险 {hiddenCosts.retryLabel}</span>
              </div>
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

            <section id="dev-tech-dossier" className="rounded-xl border border-slate-200/85 bg-white p-4 space-y-3 dark:border-slate-800 dark:bg-slate-900">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">开发者与服务器线路底细</h3>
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
            <div className="border-t border-slate-100 pt-5 dark:border-slate-800">
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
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
            </div>
          </div>
        )}
      </div>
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
