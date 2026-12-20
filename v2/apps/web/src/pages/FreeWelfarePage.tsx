import { type FormEvent, Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import {
  ArrowRight,
  Ban,
  BookOpen,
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
  Lock,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Ticket,
  UserCheck,
  UserPlus,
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
import { SmartGateActionButton } from "../components/SevenGateStrip";
import { StabilityMeter } from "../components/StabilityMeter";
import { usePageSeo } from "../lib/usePageSeo";

type FreeSortKey = "recommend" | "speed" | "scale";
type FreePageTab = "directory" | "invoke";

const SORT_OPTIONS: ReadonlyArray<{ id: FreeSortKey; label: string }> = [
  { id: "recommend", label: "综合高稳" },
  { id: "speed", label: "延迟最快" },
  { id: "scale", label: "人气最旺" },
];

const OFFICIAL_SETUP_HREF =
  "/setup?baseUrl=https://free.agentied.top&name=Agentied+%E5%85%AC%E7%9B%8A%E9%BB%91%E5%8D%A1";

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
  return sp.get("tab") === "invoke" ? "invoke" : "directory";
}

function hasVaultApiKey(entry: VaultEntry | undefined): boolean {
  if (!entry) return false;
  if (entry.apiKey && entry.apiKey.trim()) return true;
  return Boolean(Array.isArray(entry.keys) && entry.keys.some((k) => Boolean(k?.apiKey?.trim())));
}

type RegistrationState = "open" | "closed" | "unknown";

const NOTICE_REDEEM_RE = /(?:兑换码|cdk|加群|qq群|tg群|telegram|福利群|领码|兑换|邀请码|口令)/i;

function getRegistrationState(row: LeaderboardRow): RegistrationState {
  if (row.dossier?.registrationEnabled === false || row.passport?.registrationEnabled === false) {
    return "closed";
  }
  if (row.dossier?.registrationEnabled === true || row.passport?.registrationEnabled === true) {
    return "open";
  }
  return "unknown";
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
    if (cnyMatch?.[2]) {
      const prefix = /注册送|新人送/.test(cnyMatch[1] ?? "") ? "注册送" : "体验金";
      return `${prefix} ¥${cnyMatch[2]}`;
    }
    const yuanMatch = text.match(
      /(注册送|新人送|送|赠|体验金|福利金)[^\d]{0,6}(\d+(?:\.\d{1,2})?)\s*元/i,
    );
    if (yuanMatch?.[2]) {
      const prefix = /注册送|新人送/.test(yuanMatch[1] ?? "") ? "注册送" : "体验金";
      return `${prefix} ¥${yuanMatch[2]}`;
    }
    const usdMatch = text.match(
      /(注册送|新人送|送|赠|体验金|福利金)[^\d$]{0,6}\$\s*(\d+(?:\.\d{1,2})?)/i,
    );
    if (usdMatch?.[2]) {
      const prefix = /注册送|新人送/.test(usdMatch[1] ?? "") ? "注册送" : "体验金";
      return `${prefix} $${usdMatch[2]}`;
    }
  }
  if (row.passport?.trialGrade === "FREE" || row.dossier?.minTopupCny === 0) {
    return "0元起试";
  }
  return null;
}

function hasTrialGift(row: LeaderboardRow): boolean {
  return (
    extractTrialBadge(row) !== null ||
    row.passport?.trialGrade === "FREE" ||
    row.dossier?.minTopupCny === 0
  );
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

interface ModelChipItem {
  key: string;
  label: string;
  cls: string;
}

/**
 * Honestly derives available flagship model chips strictly from real LeaderboardRow fields.
 */
function buildModelChips(row: LeaderboardRow): ModelChipItem[] {
  const chips: ModelChipItem[] = [];
  if (row.deepseek != null) {
    chips.push({
      key: "deepseek",
      label: "DeepSeek",
      cls: "bg-sky-50 text-sky-700 ring-sky-200/80 dark:bg-sky-950/55 dark:text-sky-300 dark:ring-sky-800/75",
    });
  }
  if (row.claude != null) {
    chips.push({
      key: "claude",
      label: "Claude",
      cls: "bg-orange-50 text-orange-700 ring-orange-200/80 dark:bg-orange-950/55 dark:text-orange-300 dark:ring-orange-800/75",
    });
  }
  if (row.gpt != null) {
    chips.push({
      key: "gpt",
      label: "GPT",
      cls: "bg-emerald-50 text-emerald-700 ring-emerald-200/80 dark:bg-emerald-950/55 dark:text-emerald-300 dark:ring-emerald-800/75",
    });
  }
  if (row.hasAnthropic) {
    chips.push({
      key: "cc",
      label: "Claude Code",
      cls: "bg-indigo-50 text-indigo-700 ring-indigo-200/80 dark:bg-indigo-950/55 dark:text-indigo-300 dark:ring-indigo-800/75",
    });
  }
  if (row.modelCount > 0) {
    chips.push({
      key: "count",
      label: `共 ${row.modelCount} 款`,
      cls: "bg-slate-100 text-slate-600 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
    });
  } else if (row.hasFree) {
    chips.push({
      key: "free-only",
      label: "免费模型",
      cls: "bg-teal-50 text-teal-700 ring-teal-200/80 dark:bg-teal-950/55 dark:text-teal-300 dark:ring-teal-800/75",
    });
  }
  return chips;
}

interface ClaimPillItem {
  key: string;
  label: string;
  title?: string;
  cls: string;
  icon?: "closed" | "gift" | "checkin" | "oauth" | "redeem";
}

function buildClaimPills(row: LeaderboardRow): ClaimPillItem[] {
  const pills: ClaimPillItem[] = [];
  const regState = getRegistrationState(row);
  const trialBadge = extractTrialBadge(row);
  const checkinSupported = Boolean(row.dossier?.checkinEnabled);
  const rawOauth = (row.dossier?.oauthProviders ?? []).filter((p) => Boolean(p && p.trim()));
  const formattedOauth = rawOauth.map(formatOauthProvider);
  const noticeRedeem = hasNoticeRedeemHint(row);

  if (regState === "closed") {
    pills.push({
      key: "closed",
      label: "暂停注册",
      title: "站方当前标记为暂停注册，新用户可能无法直接开号",
      cls: "bg-rose-50 text-rose-700 ring-rose-200/90 dark:bg-rose-950/65 dark:text-rose-300 dark:ring-rose-800/80",
      icon: "closed",
    });
  }

  if (trialBadge) {
    pills.push({
      key: "trial",
      label: trialBadge,
      title: "根据站方公开试水门槛 / 公告提取",
      cls: "bg-amber-50 text-amber-800 ring-amber-200/85 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/80",
      icon: "gift",
    });
  }

  if (checkinSupported) {
    pills.push({
      key: "checkin",
      label: "每日签到",
      title: "支持每日签到领取免费额度",
      cls: "bg-emerald-50 text-emerald-700 ring-emerald-200/85 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/80",
      icon: "checkin",
    });
  }

  if (formattedOauth.length > 0) {
    const visible = formattedOauth.slice(0, 2).join(" / ");
    const extra = formattedOauth.length > 2 ? ` +${formattedOauth.length - 2}` : "";
    pills.push({
      key: "oauth",
      label: `${visible}${extra}`,
      title: `支持快捷登录：${formattedOauth.join(" / ")}`,
      cls: "bg-sky-50 text-sky-700 ring-sky-200/85 dark:bg-sky-950/55 dark:text-sky-300 dark:ring-sky-800/80",
      icon: "oauth",
    });
  }

  if (noticeRedeem) {
    pills.push({
      key: "redeem",
      label: "含兑换码/公告说明",
      title: "站方公告包含兑换码、加群或领额度说明，点击「攻略」查看原文",
      cls: "bg-violet-50 text-violet-700 ring-violet-200/80 dark:bg-violet-950/55 dark:text-violet-300 dark:ring-violet-800/75",
      icon: "redeem",
    });
  }

  if (
    !trialBadge &&
    row.dossier?.minTopupCny != null &&
    row.dossier.minTopupCny > 0
  ) {
    pills.push({
      key: "min-topup",
      label: `起充 ¥${row.dossier.minTopupCny}`,
      title: `站方最低充值门槛约 ¥${row.dossier.minTopupCny}（另含免费模型分组）`,
      cls: "bg-slate-100 text-slate-600 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
    });
  }

  if (pills.length === 0 && row.hasFree) {
    pills.push({
      key: "free-group",
      label: "免费模型分组",
      title: "站点提供免费模型调用分组",
      cls: "bg-teal-50 text-teal-700 ring-teal-200/80 dark:bg-teal-950/55 dark:text-teal-300 dark:ring-teal-800/80",
    });
  }

  return pills;
}

export function FreeWelfarePage() {
  usePageSeo({
    title: "免费 AI API 中转站与福利公益池实测 · 每日更新 | RelayPrice",
    description:
      "实时汇总免费 AI API 中转站与福利公益池：0 元模型、注册体验金、每日签到与 OAuth 可用渠道，标注每站免费额度与使用限制；0 元不等于无限量，请按公开规则小额核对后再用于生产。",
    canonicalPath: "/free",
  });
  const { vault, unifiedProfile, siteTokenMap, authToken, authUnlocked } = useAppStore();
  const searchStr = useSearch();
  const [, setLocation] = useLocation();

  // Tab state synced with ?tab=invoke
  const [activeTab, setActiveTab] = useState<FreePageTab>(() => parseTabFromSearch(searchStr));
  const [quickAddSeed, setQuickAddSeed] = useState<FreePoolQuickAddSeed | null>(null);

  useEffect(() => {
    setActiveTab(parseTabFromSearch(searchStr));
  }, [searchStr]);

  const switchTab = useCallback(
    (next: FreePageTab) => {
      setActiveTab(next);
      setLocation(next === "invoke" ? "/free?tab=invoke" : "/free", { replace: true });
    },
    [setLocation],
  );

  // Filter & sort state
  const [onlyCheckin, setOnlyCheckin] = useState(false);
  const [onlyOauth, setOnlyOauth] = useState(false);
  const [onlyClaudeCode, setOnlyClaudeCode] = useState(false);
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [onlyOpenReg, setOnlyOpenReg] = useState(false);
  const [onlyTrialGift, setOnlyTrialGift] = useState(false);
  const [sort, setSort] = useState<FreeSortKey>("recommend");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);

  // L2 inline expandable claim guide row
  const [expandedSiteId, setExpandedSiteId] = useState<string | null>(null);

  useEffect(() => {
    setExpandedSiteId(null);
  }, [page]);

  // Compact identity popover state (closed by default to keep above-the-fold tight!)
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
      sort,
      onlyCheckin,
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
        onlyCheckin: onlyCheckin || undefined,
        onlyOauth: onlyOauth || undefined,
        onlyClaudeCode: onlyClaudeCode || undefined,
        onlyVerified: onlyVerified || undefined,
        sort,
        q: debouncedQ || undefined,
        page,
      }),
    placeholderData: keepPreviousData,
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
  const totalFree = pagination?.total ?? 0;
  const totalPages = Math.max(1, pagination?.totalPages ?? 1);

  const { displayedRows, openRegCountOnPage, trialGiftCountOnPage, closedCountOnPage } =
    useMemo(() => {
      let openCount = 0;
      let trialCount = 0;
      let closedCount = 0;
      for (const r of rows) {
        const reg = getRegistrationState(r);
        if (reg === "closed") closedCount += 1;
        else openCount += 1;
        if (hasTrialGift(r)) trialCount += 1;
      }

      const filtered = rows.filter((r) => {
        if (onlyOpenReg && getRegistrationState(r) === "closed") return false;
        if (onlyTrialGift && !hasTrialGift(r)) return false;
        return true;
      });

      // Sink explicitly closed-registration stations to the bottom of the current page
      // while preserving original API ranking order within each group.
      const sorted = [...filtered].sort((a, b) => {
        const aClosed = getRegistrationState(a) === "closed" ? 1 : 0;
        const bClosed = getRegistrationState(b) === "closed" ? 1 : 0;
        return aClosed - bClosed;
      });

      return {
        displayedRows: sorted,
        openRegCountOnPage: openCount,
        trialGiftCountOnPage: trialCount,
        closedCountOnPage: closedCount,
      };
    }, [rows, onlyOpenReg, onlyTrialGift]);

  const hasClientFilter = onlyOpenReg || onlyTrialGift;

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

  const isAllFilterActive =
    !onlyCheckin &&
    !onlyOauth &&
    !onlyClaudeCode &&
    !onlyVerified &&
    !onlyOpenReg &&
    !onlyTrialGift;

  const resetToAllFilters = () => {
    setOnlyCheckin(false);
    setOnlyOauth(false);
    setOnlyClaudeCode(false);
    setOnlyVerified(false);
    setOnlyOpenReg(false);
    setOnlyTrialGift(false);
    setPage(1);
  };

  const resetAllWithSearch = () => {
    resetToAllFilters();
    setQ("");
    setSort("recommend");
  };

  const toggleExpand = useCallback((siteId: string) => {
    setExpandedSiteId((prev) => (prev === siteId ? null : siteId));
  }, []);

  const handleOpenTop4 = () => {
    const pool = displayedRows.length > 0 ? displayedRows : rows;
    const candidates = pool
      .filter(
        (r) =>
          getRegistrationState(r) !== "closed" &&
          Boolean(r.siteToken || (!isMaskedDomain(r.domain) && r.domain.includes("."))),
      )
      .slice(0, 4);
    const targets = candidates.length > 0 ? candidates : pool.slice(0, 4);
    if (targets.length === 0) return;
    appStore.openMultiWorkspace(
      targets.map((r) => ({
        domain: r.domain,
        name: r.name || r.domainMasked || r.domain,
        siteToken: r.siteToken,
      })),
      "grid4",
    );
  };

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
    const checkinSupported = Boolean(row.dossier?.checkinEnabled);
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
    const trialBadge = extractTrialBadge(row);
    const defaultNote = [
      "公益免费站",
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
      model: existing?.model,
      protocol: existing?.protocol,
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

    setQuickAddSeed({
      name: entryPayload.name,
      baseUrl: entryPayload.baseUrl,
      model: existing?.model || (row.hasAnthropic ? "claude-sonnet-5-5" : "deepseek-v4.1-flash"),
      protocol: existing?.protocol || (row.hasAnthropic ? "anthropic" : "openai"),
    });
    switchTab("invoke");
  };

  const handleOpenConfig = (row: LeaderboardRow) => {
    const cleanDom = resolveCleanDomainSync(row, siteTokenMap);
    const saved = cleanDom ? vaultByDomain.get(cleanDom) : undefined;
    appStore.openConfigGenerator({
      name: row.name || row.domainMasked || row.domain,
      baseUrl: cleanDom ? `https://${cleanDom}` : undefined,
      apiKey: saved?.apiKey || undefined,
      model: saved?.model || (row.hasAnthropic ? "claude-sonnet-5-5" : undefined),
    });
  };

  const renderModelChips = (row: LeaderboardRow, scrollable = false) => {
    const chips = buildModelChips(row);
    const hasRank = row.trafficRank != null && row.trafficRank > 0;
    if (chips.length === 0 && !hasRank) return null;

    return (
      <div
        className={
          scrollable
            ? "rp-no-scrollbar flex flex-nowrap items-center gap-1 overflow-x-auto"
            : "flex flex-wrap items-center gap-1"
        }
      >
        {chips.map((c) => (
          <span
            key={c.key}
            className={`inline-flex shrink-0 items-center rounded px-1.5 py-[1px] text-[10.5px] font-medium ring-1 ${c.cls}`}
          >
            {c.label}
          </span>
        ))}
        {hasRank && (
          <span
            title="全球站点访问热度排名参考"
            className="shrink-0 font-mono text-[10px] text-slate-400 tnum dark:text-slate-500"
          >
            {fmtRank(row.trafficRank!)}
          </span>
        )}
      </div>
    );
  };

  const renderClaimPills = (
    row: LeaderboardRow,
    opts?: { scrollable?: boolean; showGuideToggle?: boolean; isExpanded?: boolean; onToggleGuide?: () => void },
  ) => {
    const pills = buildClaimPills(row);
    const scrollable = Boolean(opts?.scrollable);
    return (
      <div
        className={
          scrollable
            ? "rp-no-scrollbar flex flex-nowrap items-center gap-1 overflow-x-auto"
            : "flex flex-wrap items-center gap-1"
        }
      >
        {pills.map((p) => (
          <span
            key={p.key}
            title={p.title}
            className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-[1px] text-[10.5px] font-medium ring-1 ${p.cls}`}
          >
            {p.icon === "closed" && <Ban className="h-2.5 w-2.5 shrink-0" />}
            {p.icon === "gift" && <Gift className="h-2.5 w-2.5 shrink-0" />}
            {p.icon === "checkin" && <CalendarCheck className="h-2.5 w-2.5 shrink-0" />}
            {p.icon === "oauth" && <KeyRound className="h-2.5 w-2.5 shrink-0" />}
            {p.icon === "redeem" && <Ticket className="h-2.5 w-2.5 shrink-0" />}
            <span>{p.label}</span>
          </span>
        ))}
        {opts?.showGuideToggle && opts.onToggleGuide && (
          <button
            type="button"
            onClick={opts.onToggleGuide}
            aria-expanded={Boolean(opts.isExpanded)}
            className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-[1px] text-[10.5px] font-semibold ring-1 transition-colors ${
              opts.isExpanded
                ? "bg-blue-600 text-white ring-blue-600 dark:bg-blue-500 dark:ring-blue-500"
                : "bg-white text-slate-600 ring-slate-200/90 hover:border-blue-300 hover:bg-blue-50/70 hover:text-blue-700 hover:ring-blue-300 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700 dark:hover:bg-blue-950/50 dark:hover:text-blue-300"
            }`}
          >
            <span>攻略</span>
            {opts.isExpanded ? (
              <ChevronUp className="h-2.5 w-2.5 shrink-0" />
            ) : (
              <ChevronDown className="h-2.5 w-2.5 shrink-0" />
            )}
          </button>
        )}
      </div>
    );
  };

  const renderClaimGuidePanel = (
    row: LeaderboardRow,
    siteId: string,
    detailHref: string,
    inPoolWithKey: boolean,
    isSaving: boolean,
  ) => {
    const regState = getRegistrationState(row);
    const checkinSupported = Boolean(row.dossier?.checkinEnabled);
    const rawOauth = (row.dossier?.oauthProviders ?? []).filter((p) => Boolean(p && p.trim()));
    const oauthFormatted = rawOauth.map(formatOauthProvider);
    const minTopupCny = row.dossier?.minTopupCny;
    const emailVerify = row.dossier?.emailVerify ?? row.passport?.emailVerify;
    const turnstile = row.dossier?.turnstile ?? row.passport?.turnstile;
    const trialGate = row.passport?.gates?.find((g) => g.key === "trial" || g.gate === 6);
    const trialSummary = trialGate?.summary?.trim() || "";
    const trialDetail = trialGate?.detail?.trim() || "";
    const noticeExcerpt = row.dossier?.noticeExcerpt?.trim() || "";
    const displayName = row.name || row.domainMasked || row.domain;

    return (
      <div className="min-w-0 space-y-2.5 rounded-lg border border-slate-200/85 bg-white p-2.5 text-[11.5px] shadow-2xs dark:border-slate-700/80 dark:bg-slate-900/90 sm:p-3">
        {/* Section 1: 领额度与注册要点 */}
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-slate-800 dark:text-slate-100">
              <BookOpen className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
              领额度与注册要点
            </span>
            <button
              type="button"
              onClick={() => setExpandedSiteId(null)}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <span>收起</span>
              <ChevronUp className="h-3 w-3" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {regState === "open" ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/80">
                <UserPlus className="h-3 w-3 shrink-0" />
                开放注册
              </span>
            ) : regState === "closed" ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/80">
                <Ban className="h-3 w-3 shrink-0" />
                暂停注册
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700">
                注册状态：待确认
              </span>
            )}

            <span
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ring-1 ${
                checkinSupported
                  ? "bg-emerald-50 text-emerald-700 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/80"
                  : "bg-slate-100 text-slate-500 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700"
              }`}
            >
              <CalendarCheck className="h-3 w-3 shrink-0" />
              {checkinSupported ? "支持每日签到" : "签到未标注"}
            </span>

            {oauthFormatted.length > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700 ring-1 ring-sky-200/80 dark:bg-sky-950/55 dark:text-sky-300 dark:ring-sky-800/80">
                <KeyRound className="h-3 w-3 shrink-0" />
                快捷登录：{oauthFormatted.join(" / ")}
              </span>
            ) : (
              <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700">
                快捷登录未标注
              </span>
            )}

            {minTopupCny != null && (
              <span
                className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium ring-1 tnum ${
                  minTopupCny === 0
                    ? "bg-amber-50 text-amber-800 ring-amber-200/85 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/80"
                    : "bg-slate-100 text-slate-600 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700"
                }`}
              >
                起充门槛：{minTopupCny === 0 ? "0 元" : `¥${minTopupCny}`}
              </span>
            )}

            {emailVerify === false && (
              <span className="inline-flex items-center rounded-md bg-emerald-50/70 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/45 dark:text-emerald-300 dark:ring-emerald-800/70">
                免邮箱验证
              </span>
            )}
            {emailVerify === true && (
              <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700">
                需邮箱验证
              </span>
            )}
            {turnstile === true && (
              <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700">
                含人机校验
              </span>
            )}
          </div>

          {(trialSummary || trialDetail) && (
            <div className="flex items-start gap-1.5 rounded-md bg-amber-50/70 px-2.5 py-1.5 text-[11.5px] text-amber-900 ring-1 ring-amber-200/75 dark:bg-amber-950/35 dark:text-amber-200 dark:ring-amber-800/60">
              <Gift className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <p className="min-w-0 break-words leading-snug">
                <span className="font-semibold">试水 / 体验金摘录：</span>
                <span>{trialSummary}</span>
                {trialDetail && trialDetail !== trialSummary && (
                  <span className="text-amber-800/85 dark:text-amber-300/85">
                    {trialSummary ? `（${trialDetail}）` : trialDetail}
                  </span>
                )}
              </p>
            </div>
          )}
        </div>

        {/* Section 2: 站方公告原话摘录 */}
        {noticeExcerpt && (
          <div className="rounded-md border-l-2 border-amber-400 bg-slate-50/90 px-2.5 py-2 dark:border-amber-500 dark:bg-slate-950/70">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
              <span>站方公告原话摘录（开号前先看清规则）</span>
              {row.dossier?.lastAnnouncementAt && (
                <span className="font-mono font-normal tnum">
                  {row.dossier.lastAnnouncementAt.slice(0, 10)}
                </span>
              )}
            </div>
            <p className="min-w-0 whitespace-pre-line break-words text-[11.5px] leading-relaxed text-slate-700 dark:text-slate-200">
              {noticeExcerpt}
            </p>
          </div>
        )}

        {/* Section 3: 2 步白嫖闭环引导 + 完整档案链接 */}
        <div className="flex flex-col gap-2 border-t border-slate-100 pt-2 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
          <div className="flex min-w-0 flex-col gap-1.5 text-[11.5px] sm:flex-row sm:flex-wrap sm:items-center">
            <button
              type="button"
              onClick={() =>
                appStore.openMiniBrowser(row.domain, displayName, row.siteToken)
              }
              className="inline-flex min-w-0 items-center gap-1 rounded-md border border-slate-200/90 bg-slate-50 px-2 py-1 text-left font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50/60 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:text-blue-300"
            >
              <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-blue-600 font-mono text-[10px] font-bold text-white">
                1
              </span>
              <span className="truncate">点「站内预览 / 直达」注册领 Key</span>
            </button>

            <ArrowRight className="hidden h-3.5 w-3.5 shrink-0 text-slate-300 sm:inline dark:text-slate-600" />

            <button
              type="button"
              onClick={() => void handleAddToPool(row)}
              disabled={isSaving}
              className="inline-flex min-w-0 items-center gap-1 rounded-md border border-blue-200/80 bg-blue-50/70 px-2 py-1 text-left font-medium text-blue-700 transition-colors hover:bg-blue-100/80 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
            >
              <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-600 font-mono text-[10px] font-bold text-white">
                2
              </span>
              <span className="truncate">
                {inPoolWithKey
                  ? "已接入聚合池 · 去多站轮换直调"
                  : "点「+ 接入聚合池」多站轮换防 429"}
              </span>
            </button>
          </div>

          <Link
            href={detailHref}
            data-guide-site={siteId}
            className="inline-flex shrink-0 items-center gap-1 self-start whitespace-nowrap font-semibold text-blue-600 hover:underline sm:self-auto dark:text-blue-400"
          >
            <span>查看站点完整档案</span>
            <ExternalLink className="h-3 w-3 shrink-0" />
          </Link>
        </div>
      </div>
    );
  };

  const handleConsumeSeed = useCallback(() => {
    setQuickAddSeed(null);
  }, []);

  return (
    <div className="min-w-0 space-y-2 pb-10">
      {/* Row 1: Ultra-Compact 48px Command Bar */}
      <header className="flex min-h-[44px] flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <h1 className="text-[20px] font-semibold leading-tight tracking-tight text-slate-900 dark:text-white sm:text-[22px]">
            免费 AI API 中转与公益免费专区
          </h1>
          <div className="rp-no-scrollbar flex max-w-full flex-nowrap items-center gap-x-1.5 overflow-x-auto text-[11.5px] text-slate-500 tnum sm:flex-wrap sm:overflow-visible dark:text-slate-400">
            <span className="shrink-0 whitespace-nowrap font-medium text-slate-700 dark:text-slate-200">
              {totalFree > 0 ? `${totalFree.toLocaleString("zh-CN")} 家免费站` : "实时收录"}
            </span>
            <span className="shrink-0 text-slate-300 dark:text-slate-700">·</span>
            <span className="shrink-0 whitespace-nowrap">0元起步</span>
            <span className="shrink-0 text-slate-300 dark:text-slate-700">·</span>
            <span className="shrink-0 whitespace-nowrap">站内多站聚合直调</span>
          </div>
        </div>

        <div className="rp-no-scrollbar flex min-w-0 max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto">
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

          <button
            type="button"
            onClick={handleOpenTop4}
            disabled={rows.length === 0}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-blue-600 px-2.5 text-[11.5px] font-semibold text-white shadow-2xs transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Grid2x2 className="h-3 w-3 shrink-0" />
            <span>1 键 4 窗试水</span>
          </button>

          <Link
            href="/verify"
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200/90 bg-white px-2 text-[11.5px] font-medium text-slate-700 shadow-2xs transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:text-blue-400"
          >
            <KeyRound className="h-3 w-3 shrink-0 text-blue-600 dark:text-blue-400" />
            <span>密码本 ({vault.length})</span>
          </Link>
        </div>
      </header>

      {/* Collapsible Compact Identity Popover (0px when closed) */}
      {showIdentityPanel && (
        <section
          aria-label="免插件快捷身份助手"
          className="rounded-xl border border-blue-200/85 bg-white px-3 py-2 shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-blue-900/70 dark:bg-slate-900"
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
                  点「+ 接入聚合池」自动派生独立强密码（仅存本机/E2EE）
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
                  免插件配号（仅存本机/E2EE）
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

      {/* Row 2: Single-Line Compact Official Welfare Strip (~44px height) */}
      <section
        aria-label="官方公益通道"
        className="flex flex-col gap-1.5 rounded-xl border border-emerald-200/85 bg-white px-3 py-1.5 shadow-[0_1px_3px_rgba(15,23,42,0.03)] sm:flex-row sm:items-center sm:justify-between dark:border-emerald-900/70 dark:bg-slate-900"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] sm:flex-nowrap">
          <span className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/65 dark:text-emerald-300 dark:ring-emerald-800/80">
            <Sparkles className="h-2.5 w-2.5 shrink-0" />
            官方公益
          </span>
          <span className="shrink-0 font-semibold text-slate-900 dark:text-white">
            <span className="font-mono text-emerald-700 dark:text-emerald-400">
              free.agentied.top
            </span>{" "}
            · 公益黑卡
          </span>
          <span className="truncate text-[11.5px] text-slate-500 dark:text-slate-400">
            0元试跑 · 测 Key 自动解锁 L2
          </span>
        </div>

        <div className="rp-no-scrollbar flex shrink-0 flex-nowrap items-center gap-1 overflow-x-auto">
          <a
            href="https://free.agentied.top/"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-emerald-600 px-2 text-[11px] font-semibold text-white transition-colors hover:bg-emerald-700"
          >
            <span>领 Key</span>
            <ExternalLink className="h-2.5 w-2.5 shrink-0" />
          </a>
          <Link
            href={OFFICIAL_SETUP_HREF}
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-emerald-200/90 bg-emerald-50/60 px-2 text-[11px] font-medium text-emerald-800 transition-colors hover:bg-emerald-100/70 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-300"
          >
            <Terminal className="h-2.5 w-2.5 shrink-0" />
            <span>配端</span>
          </Link>
          <Link
            href="/verify"
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200/90 bg-white px-2 text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <ShieldCheck className="h-2.5 w-2.5 shrink-0 text-blue-600 dark:text-blue-400" />
            <span>验真</span>
          </Link>
        </div>
      </section>

      {/* Row 3: ONE Unified Main White Surface */}
      <div className="overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        {/* Top Integrated Segmented Switcher */}
        <div className="rp-no-scrollbar flex flex-nowrap items-center justify-between gap-2 overflow-x-auto border-b border-slate-100 bg-slate-50/75 px-3 py-1.5 dark:border-slate-800 dark:bg-slate-950/50">
          <div className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-slate-200/70 p-0.5 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => switchTab("directory")}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[12px] font-semibold transition-colors ${
                activeTab === "directory"
                  ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-900 dark:text-white"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
              }`}
            >
              <span>公益站目录</span>
              {totalFree > 0 && (
                <span className="rounded bg-slate-100 px-1 py-px font-mono text-[10px] font-semibold text-slate-500 tnum dark:bg-slate-800 dark:text-slate-400">
                  {totalFree.toLocaleString("zh-CN")}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => switchTab("invoke")}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[12px] font-semibold transition-colors ${
                activeTab === "invoke"
                  ? "bg-white text-blue-700 shadow-2xs dark:bg-slate-900 dark:text-blue-300"
                  : "text-slate-600 hover:text-blue-700 dark:text-slate-300 dark:hover:text-blue-300"
              }`}
            >
              <Zap className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              <span>站内多站聚合直调</span>
              <span
                className={`rounded px-1.5 py-px font-mono text-[10px] font-semibold tnum ${
                  poolReadyCount > 0
                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                }`}
              >
                已接入 {poolReadyCount} 站
              </span>
            </button>
          </div>

          <span className="hidden shrink-0 text-[11px] text-slate-400 md:inline">
            {activeTab === "directory"
              ? "领 Key 后点「+ 接入聚合池」，多个公益站自动轮换切流"
              : "支持 1–8 个公益站顺次故障切换 · 也可导出本地代理给外部客户端"}
          </span>
        </div>

        {activeTab === "invoke" ? (
          <div className="p-2.5 sm:p-3">
            <FreePoolWorkbench
              quickAddSeed={quickAddSeed}
              onConsumeSeed={handleConsumeSeed}
            />
          </div>
        ) : (
          <>
            {/* Integrated Filter + Sort + Search Bar inside SAME Card */}
            <div className="flex flex-col gap-1.5 border-b border-slate-100 px-3 py-1.5 lg:flex-row lg:items-center lg:justify-between dark:border-slate-800">
              <div className="rp-no-scrollbar flex flex-nowrap items-center gap-1 overflow-x-auto sm:flex-wrap">
                <button
                  type="button"
                  onClick={resetToAllFilters}
                  className={`h-6 shrink-0 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-colors ${
                    isAllFilterActive
                      ? "bg-slate-900 text-white dark:bg-blue-600"
                      : "border border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  全部免费
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOnlyOpenReg((v) => !v);
                  }}
                  className={`inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-colors ${
                    onlyOpenReg
                      ? "bg-teal-600 text-white"
                      : "border border-slate-200/90 bg-white text-slate-600 hover:border-teal-300 hover:text-teal-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  <UserPlus className="h-3 w-3 shrink-0" />
                  <span>开放注册</span>
                  {rows.length > 0 && closedCountOnPage > 0 && (
                    <span
                      className={`rounded px-1 font-mono text-[10px] tnum ${
                        onlyOpenReg
                          ? "bg-white/20 text-white"
                          : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {openRegCountOnPage}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOnlyTrialGift((v) => !v);
                  }}
                  className={`inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-colors ${
                    onlyTrialGift
                      ? "bg-amber-600 text-white"
                      : "border border-slate-200/90 bg-white text-slate-600 hover:border-amber-300 hover:text-amber-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  <Gift className="h-3 w-3 shrink-0" />
                  <span>注册即送</span>
                  {rows.length > 0 && (
                    <span
                      className={`rounded px-1 font-mono text-[10px] tnum ${
                        onlyTrialGift
                          ? "bg-white/20 text-white"
                          : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {trialGiftCountOnPage}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOnlyCheckin((v) => !v);
                    setPage(1);
                  }}
                  className={`inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-colors ${
                    onlyCheckin
                      ? "bg-emerald-600 text-white"
                      : "border border-slate-200/90 bg-white text-slate-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  <CalendarCheck className="h-3 w-3 shrink-0" />
                  <span>可签到</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOnlyOauth((v) => !v);
                    setPage(1);
                  }}
                  className={`h-6 shrink-0 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-colors ${
                    onlyOauth
                      ? "bg-blue-600 text-white"
                      : "border border-slate-200/90 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  快捷登录
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOnlyClaudeCode((v) => !v);
                    setPage(1);
                  }}
                  className={`h-6 shrink-0 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-colors ${
                    onlyClaudeCode
                      ? "bg-indigo-600 text-white"
                      : "border border-slate-200/90 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  Claude Code
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOnlyVerified((v) => !v);
                    setPage(1);
                  }}
                  className={`inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-colors ${
                    onlyVerified
                      ? "bg-emerald-600 text-white"
                      : "border border-slate-200/90 bg-white text-slate-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  }`}
                >
                  <ShieldCheck className="h-3 w-3 shrink-0" />
                  <span>已实测</span>
                </button>
              </div>

              <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center lg:shrink-0">
                <div className="rp-no-scrollbar flex flex-nowrap items-center gap-0.5 overflow-x-auto rounded-lg bg-slate-100/90 p-0.5 dark:bg-slate-800/80">
                  {SORT_OPTIONS.map((opt) => {
                    const active = sort === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setSort(opt.id);
                          setPage(1);
                        }}
                        className={`h-6 shrink-0 whitespace-nowrap rounded-md px-2 text-[11px] font-medium transition-colors ${
                          active
                            ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-900 dark:text-white"
                            : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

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
            </div>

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
                    className="flex animate-pulse items-center justify-between gap-3 px-2 py-2.5"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <div className="h-7 w-7 shrink-0 rounded-lg bg-slate-200/80 dark:bg-slate-800" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="h-3.5 w-40 max-w-full rounded bg-slate-200/80 dark:bg-slate-800" />
                        <div className="h-3 w-52 max-w-full rounded bg-slate-100 dark:bg-slate-800/70" />
                      </div>
                    </div>
                    <div className="hidden h-6 w-44 rounded bg-slate-100 dark:bg-slate-800 sm:block" />
                  </div>
                ))}
              </div>
            ) : rows.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <p className="text-[13.5px] font-semibold text-slate-800 dark:text-slate-100">
                  当前筛选条件下暂无匹配的公益免费站
                </p>
                <p className="mt-1 text-[12px] text-slate-500 dark:text-slate-400">
                  可尝试放宽签到、快捷登录或实测筛选条件
                </p>
                <button
                  type="button"
                  onClick={resetAllWithSearch}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>重置全部筛选</span>
                </button>
              </div>
            ) : (
              <div className={`transition-opacity ${isFetching ? "opacity-80" : "opacity-100"}`}>
                {/* Client-side page filter status hint */}
                {hasClientFilter && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-blue-50/45 px-3 py-1.5 text-[11.5px] text-slate-600 dark:border-slate-800 dark:bg-blue-950/25 dark:text-slate-300">
                    <span className="tnum">
                      当前页命中{" "}
                      <b className="font-semibold text-slate-900 dark:text-white">
                        {displayedRows.length}
                      </b>{" "}
                      / {rows.length} 家
                      {onlyOpenReg ? " · 已隐藏暂停注册" : ""}
                      {onlyTrialGift ? " · 仅看注册即送 / 0元起试" : ""}
                      {totalPages > 1 ? "（可翻页继续筛选）" : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setOnlyOpenReg(false);
                        setOnlyTrialGift(false);
                      }}
                      className="shrink-0 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                    >
                      显示本页全部
                    </button>
                  </div>
                )}

                {displayedRows.length === 0 ? (
                  <div className="px-4 py-8 text-center">
                    <p className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">
                      第 {page} 页暂无同时满足「{onlyOpenReg ? "开放注册" : ""}
                      {onlyOpenReg && onlyTrialGift ? " + " : ""}
                      {onlyTrialGift ? "注册即送" : ""}」的公益站
                    </p>
                    <p className="mt-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                      可清空本页快捷筛选，或翻到下一页继续查看
                    </p>
                    <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setOnlyOpenReg(false);
                          setOnlyTrialGift(false);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>显示本页全部 ({rows.length})</span>
                      </button>
                      {page < totalPages && (
                        <button
                          type="button"
                          onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                          className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-blue-700"
                        >
                          <span>看下一页</span>
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Desktop Table (md+) — Free-user mental model: Site & Models | How to Claim & Threshold | Stability | Actions */}
                    <div className="hidden overflow-x-auto md:block">
                      <table className="w-full border-collapse text-left">
                        <thead>
                          <tr className="border-b border-slate-200/80 bg-slate-50/75 text-[11px] font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                            <th className="w-9 py-1.5 pl-3 pr-1 text-center">#</th>
                            <th className="min-w-[235px] py-1.5 px-2">公益站点 &amp; 可用模型</th>
                            <th className="min-w-[230px] py-1.5 px-2">怎么领额度 &amp; 门槛</th>
                            <th className="w-[132px] py-1.5 px-2">存活 &amp; 响应</th>
                            <th className="w-[295px] py-1.5 pl-2 pr-3 text-right">直调 / 操作</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                          {displayedRows.map((row, idx) => {
                            const rankNum = (page - 1) * (pagination?.pageSize || 25) + idx + 1;
                            const siteId = row.siteToken || row.domain;
                            const displayDomain = row.domainMasked || row.domain;
                            const cleanDom = resolveCleanDomainSync(row, siteTokenMap);
                            const vaultEntry = cleanDom ? vaultByDomain.get(cleanDom) : undefined;
                            const inPoolWithKey = hasVaultApiKey(vaultEntry);
                            const isSaving = Boolean(savingMap[siteId]);
                            const detailHref = getDetailHref(row);
                            const isClosedReg = getRegistrationState(row) === "closed";
                            const isVerified = row.verifLevel === "L2+" || row.verifLevel === "L4+";
                            const isExpanded = expandedSiteId === siteId;

                            return (
                              <Fragment key={`d-${siteId}`}>
                                <tr
                                  className={`transition-colors ${
                                    isExpanded
                                      ? "bg-blue-50/35 dark:bg-blue-950/20"
                                      : isClosedReg
                                        ? "bg-slate-50/40 opacity-80 hover:bg-slate-50/90 dark:bg-slate-950/30 dark:hover:bg-slate-800/35"
                                        : "hover:bg-slate-50/80 dark:hover:bg-slate-800/35"
                                  }`}
                                >
                                  <td className="py-1.5 pl-3 pr-1 text-center font-mono text-[11px] font-semibold text-slate-400 tnum">
                                    {rankNum}
                                  </td>

                                  <td className="min-w-0 py-1.5 px-2">
                                    <div className="flex items-center gap-2">
                                      <span
                                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[11.5px] font-semibold ring-1 ${
                                          isClosedReg
                                            ? "bg-slate-100 text-slate-500 ring-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700"
                                            : "bg-emerald-50 text-emerald-700 ring-emerald-200/75 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/80"
                                        }`}
                                      >
                                        {stationMonogram(row.name, displayDomain)}
                                      </span>
                                      <div className="min-w-0 flex-1 space-y-0.5">
                                        <div className="flex items-center gap-1.5 overflow-hidden whitespace-nowrap">
                                          <Link
                                            href={detailHref}
                                            className="max-w-[180px] truncate text-[13px] font-semibold leading-tight text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                                          >
                                            {row.name || displayDomain}
                                          </Link>
                                          <span className="max-w-[125px] truncate font-mono text-[10.5px] text-slate-400">
                                            {cleanDom || displayDomain}
                                          </span>
                                          <span className="shrink-0 rounded bg-slate-100 px-1 py-px font-mono text-[10px] font-semibold text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                                            {row.grade}·{Math.round(row.score)}
                                          </span>
                                          {isVerified && (
                                            <span
                                              title={`已实测验证 (${row.verifLevel})`}
                                              className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-50 px-1 py-px text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70"
                                            >
                                              <ShieldCheck className="h-2.5 w-2.5 shrink-0" />
                                              <span>实测</span>
                                            </span>
                                          )}
                                        </div>
                                        {renderModelChips(row, false)}
                                      </div>
                                    </div>
                                  </td>

                                  <td className="py-1.5 px-2 align-middle">
                                    {renderClaimPills(row, {
                                      showGuideToggle: true,
                                      isExpanded,
                                      onToggleGuide: () => toggleExpand(siteId),
                                    })}
                                  </td>

                                  <td className="py-1.5 px-2 align-middle">
                                    <StabilityMeter
                                      uptime30d={row.uptime30d}
                                      medianMs={row.medianMs}
                                      hbStrip=""
                                      verifLevel={row.verifLevel}
                                      verifTps={row.verifTps}
                                      verifTtftMs={row.verifTtftMs}
                                      compact
                                    />
                                  </td>

                                  <td className="py-1.5 pl-2 pr-3 align-middle text-right">
                                    <div className="inline-flex items-center justify-end gap-1">
                                      <button
                                        type="button"
                                        onClick={() => void handleAddToPool(row)}
                                        disabled={isSaving}
                                        className={`inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] font-semibold transition-colors ${
                                          inPoolWithKey
                                            ? "border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/80 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                            : "border border-blue-200/90 bg-blue-50/80 text-blue-700 hover:bg-blue-100/80 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                                        }`}
                                      >
                                        {inPoolWithKey ? (
                                          <>
                                            <span>已接入 · 去直调</span>
                                            <Zap className="h-3 w-3 shrink-0 text-amber-500" />
                                          </>
                                        ) : (
                                          <>
                                            <Plus className="h-3 w-3 shrink-0" />
                                            <span>{isSaving ? "解锁中…" : "接入聚合池"}</span>
                                          </>
                                        )}
                                      </button>

                                      {row.passport ? (
                                        <SmartGateActionButton
                                          passport={row.passport}
                                          domain={row.domain}
                                          siteToken={row.siteToken}
                                          name={row.name || displayDomain}
                                          compact
                                          onOpenPreview={() =>
                                            appStore.openMiniBrowser(
                                              row.domain,
                                              row.name || displayDomain,
                                              row.siteToken,
                                            )
                                          }
                                          onOpenCompanion={() =>
                                            appStore.openMiniBrowser(
                                              row.domain,
                                              row.name || displayDomain,
                                              row.siteToken,
                                            )
                                          }
                                          onOpenOutbound={() => void handleOpenOutbound(row)}
                                        />
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            appStore.openMiniBrowser(
                                              row.domain,
                                              row.name || displayDomain,
                                              row.siteToken,
                                            )
                                          }
                                          className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md bg-blue-600 px-2 text-[11px] font-medium text-white transition-colors hover:bg-blue-700"
                                        >
                                          <Globe className="h-3 w-3 shrink-0" />
                                          <span>站内开窗</span>
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        onClick={() => handleOpenConfig(row)}
                                        title="一键生成客户端配置（Claude Code / Cursor / OpenAI）"
                                        className="inline-flex h-7 items-center gap-0.5 whitespace-nowrap rounded-md border border-slate-200/90 bg-white px-2 text-[11px] font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                                      >
                                        <Wrench className="h-3 w-3 shrink-0 text-slate-500" />
                                        <span>配端</span>
                                      </button>

                                      <Link
                                        href={detailHref}
                                        className="inline-flex h-7 items-center whitespace-nowrap rounded-md border border-slate-200/90 bg-white px-2 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-blue-700 dark:hover:text-blue-400"
                                      >
                                        详情
                                      </Link>
                                    </div>
                                  </td>
                                </tr>

                                {isExpanded && (
                                  <tr className="bg-slate-50/80 dark:bg-slate-950/60">
                                    <td colSpan={5} className="px-3 py-2.5 sm:px-4">
                                      {renderClaimGuidePanel(
                                        row,
                                        siteId,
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

                    {/* Crisp Native Mobile Cards (< md) — zero horizontal overflow at 393px */}
                    <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800/80">
                      {displayedRows.map((row, idx) => {
                        const rankNum = (page - 1) * (pagination?.pageSize || 25) + idx + 1;
                        const siteId = row.siteToken || row.domain;
                        const displayDomain = row.domainMasked || row.domain;
                        const cleanDom = resolveCleanDomainSync(row, siteTokenMap);
                        const vaultEntry = cleanDom ? vaultByDomain.get(cleanDom) : undefined;
                        const inPoolWithKey = hasVaultApiKey(vaultEntry);
                        const isSaving = Boolean(savingMap[siteId]);
                        const detailHref = getDetailHref(row);
                        const isClosedReg = getRegistrationState(row) === "closed";
                        const isVerified = row.verifLevel === "L2+" || row.verifLevel === "L4+";
                        const isExpanded = expandedSiteId === siteId;

                        return (
                          <article
                            key={`m-${siteId}`}
                            className={`min-w-0 space-y-1.5 p-2.5 ${
                              isExpanded
                                ? "bg-blue-50/25 dark:bg-blue-950/15"
                                : isClosedReg
                                  ? "bg-slate-50/40 opacity-85 dark:bg-slate-950/25"
                                  : ""
                            }`}
                          >
                            {/* Row 1: Rank + Monogram + Name/Domain + Stability */}
                            <div className="flex min-w-0 items-start justify-between gap-2">
                              <div className="flex min-w-0 flex-1 items-center gap-2">
                                <span className="shrink-0 font-mono text-[10.5px] font-semibold text-slate-400 tnum">
                                  #{rankNum}
                                </span>
                                <span
                                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[11px] font-semibold ring-1 ${
                                    isClosedReg
                                      ? "bg-slate-100 text-slate-500 ring-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700"
                                      : "bg-emerald-50 text-emerald-700 ring-emerald-200/75 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/80"
                                  }`}
                                >
                                  {stationMonogram(row.name, displayDomain)}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1">
                                    <Link
                                      href={detailHref}
                                      className="truncate text-[13.5px] font-semibold leading-tight text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                                    >
                                      {row.name || displayDomain}
                                    </Link>
                                    <span className="shrink-0 rounded bg-slate-100 px-1 py-px font-mono text-[10px] font-semibold text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                                      {row.grade}
                                    </span>
                                    {isVerified && (
                                      <ShieldCheck
                                        aria-label="已实测"
                                        className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400"
                                      />
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1 text-[10.5px] text-slate-500 tnum dark:text-slate-400">
                                    <span className="max-w-[125px] truncate font-mono">
                                      {cleanDom || displayDomain}
                                    </span>
                                    {row.modelCount > 0 && (
                                      <>
                                        <span className="text-slate-300 dark:text-slate-700">·</span>
                                        <span className="shrink-0">{row.modelCount}款</span>
                                      </>
                                    )}
                                    {row.trafficRank != null && row.trafficRank > 0 && (
                                      <>
                                        <span className="text-slate-300 dark:text-slate-700">·</span>
                                        <span className="shrink-0">{fmtRank(row.trafficRank)}</span>
                                      </>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <div className="shrink-0 text-right">
                                <StabilityMeter
                                  uptime30d={row.uptime30d}
                                  medianMs={row.medianMs}
                                  hbStrip=""
                                  verifLevel={row.verifLevel}
                                  verifTps={row.verifTps}
                                  verifTtftMs={row.verifTtftMs}
                                  compact
                                />
                              </div>
                            </div>

                            {/* Row 2: Available models + How-to-claim pill strip (horizontally scrollable, 0 overflow) */}
                            <div className="space-y-1">
                              {renderClaimPills(row, { scrollable: true })}
                              {renderModelChips(row, true)}
                            </div>

                            {/* Row 3: Compact single-row touch actions with L2 攻略 toggle */}
                            <div className="flex min-w-0 items-center gap-1.5 pt-0.5">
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
                                    <span className="truncate">已接入 · 去直调</span>
                                    <Zap className="h-3 w-3 shrink-0 text-amber-500" />
                                  </>
                                ) : (
                                  <>
                                    <Plus className="h-3 w-3 shrink-0" />
                                    <span className="truncate">
                                      {isSaving ? "解锁中…" : "接入聚合池"}
                                    </span>
                                  </>
                                )}
                              </button>

                              {row.passport ? (
                                <SmartGateActionButton
                                  passport={row.passport}
                                  domain={row.domain}
                                  siteToken={row.siteToken}
                                  name={row.name || displayDomain}
                                  compact
                                  className="h-7 shrink-0 rounded-md px-2 text-[11px] font-semibold"
                                  onOpenPreview={() =>
                                    appStore.openMiniBrowser(
                                      row.domain,
                                      row.name || displayDomain,
                                      row.siteToken,
                                    )
                                  }
                                  onOpenCompanion={() =>
                                    appStore.openMiniBrowser(
                                      row.domain,
                                      row.name || displayDomain,
                                      row.siteToken,
                                    )
                                  }
                                  onOpenOutbound={() => void handleOpenOutbound(row)}
                                />
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    appStore.openMiniBrowser(
                                      row.domain,
                                      row.name || displayDomain,
                                      row.siteToken,
                                    )
                                  }
                                  className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-blue-600 px-2 text-[11px] font-semibold text-white hover:bg-blue-700"
                                >
                                  <Globe className="h-3 w-3 shrink-0" />
                                  <span>开窗</span>
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => handleOpenConfig(row)}
                                className="inline-flex h-7 shrink-0 items-center justify-center rounded-md border border-slate-200/90 bg-white px-2 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                              >
                                配端
                              </button>

                              <button
                                type="button"
                                onClick={() => toggleExpand(siteId)}
                                aria-expanded={isExpanded}
                                className={`inline-flex h-7 shrink-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-md px-2 text-[11px] font-semibold transition-colors ${
                                  isExpanded
                                    ? "bg-blue-600 text-white dark:bg-blue-500"
                                    : "border border-slate-200/90 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                }`}
                              >
                                <span>攻略</span>
                                {isExpanded ? (
                                  <ChevronUp className="h-3 w-3 shrink-0" />
                                ) : (
                                  <ChevronDown className="h-3 w-3 shrink-0" />
                                )}
                              </button>
                            </div>

                            {/* L2 Inline Expandable Claim Guide (Mobile) */}
                            {isExpanded && (
                              <div className="pt-1">
                                {renderClaimGuidePanel(
                                  row,
                                  siteId,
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
                  </>
                )}

                {/* Pagination Footer inside SAME unified card */}
                {totalPages > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/60 px-3 py-1.5 text-[11.5px] dark:border-slate-800 dark:bg-slate-950/50">
                    <span className="text-slate-500 tnum dark:text-slate-400">
                      第 <b className="font-semibold text-slate-800 dark:text-slate-200">{page}</b> /{" "}
                      {totalPages} 页 · 共 {totalFree.toLocaleString("zh-CN")} 家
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

      {/* Subtle Single-Line Bottom Upgrade Strip */}
      <footer className="flex flex-col gap-1.5 rounded-xl border border-slate-200/85 bg-white px-3 py-2 text-[11.5px] shadow-[0_1px_3px_rgba(15,23,42,0.03)] sm:flex-row sm:items-center sm:justify-between dark:border-slate-800 dark:bg-slate-900">
        <p className="text-slate-600 dark:text-slate-300">
          免费站限速、掉线或额度用完？→ 一键切到自营 1:1 稳定通道（复用同一套客户端配置）
        </p>
        <Link
          href="/api"
          className="inline-flex shrink-0 items-center gap-1 self-start font-semibold text-blue-600 hover:underline sm:self-auto dark:text-blue-400"
        >
          <span>查看自营 API →</span>
        </Link>
      </footer>
    </div>
  );
}
