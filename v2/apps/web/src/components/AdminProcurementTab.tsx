import { Fragment, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Edit3,
  Eye,
  ExternalLink,
  Grid2x2,
  KeyRound,
  MonitorUp,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShoppingCart,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  batchAdminProcurementStage,
  createDynamicModelProcurement,
  deleteAdminProcurementDecision,
  deleteAdminProcurementProject,
  fetchAdminProcurement,
  fetchAssistedOnboardingQueue,
  importExistingProcurementAccounts,
  openProcurementLoggedInBrowser,
  searchRelayCompareModels,
  startAssistedOnboardingQueue,
  upsertAdminProcurementDecision,
  upsertAdminProcurementProject,
  type AssistedQueueCandidateItem,
  type AssistedQueueStatus,
  type ProcurementCandidateRow,
  type ProcurementCategory,
  type ProcurementProjectSummary,
  type ProcurementStage,
  type RelayCompareModelSearchHit,
} from "../lib/api";
import { ProcurementLiveConsoleModal } from "./ProcurementLiveConsoleModal";
import {
  appStore,
} from "../lib/store";
import { getUnifiedRating } from "./StationIdentity";
import { AuthenticityShieldPill, resolveAuthenticityShield } from "./StabilityMeter";
import {
  batchEncryptAndUploadAdminVault,
  fetchAdminE2eeSummary,
  setAdminBearerToken,
  type AdminE2eeSummary,
  type E2eeSitePayload,
} from "../lib/e2eeCloudVault";

const STAGE_META: Record<
  ProcurementStage,
  { label: string; badgeCls: string }
> = {
  shortlisted: {
    label: "SOP 入围待核",
    badgeCls:
      "bg-slate-100 text-slate-700 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
  },
  stage25_verified: {
    label: "Stage 2.5 已登核价",
    badgeCls:
      "bg-blue-50 text-blue-700 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800",
  },
  gate2_approved: {
    label: "Gate 2 批准试充",
    badgeCls:
      "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800",
  },
  pilot_testing: {
    label: "Stage 3 试跑对账中",
    badgeCls:
      "bg-purple-50 text-purple-700 ring-purple-200 dark:bg-purple-950/60 dark:text-purple-300 dark:ring-purple-800",
  },
  gate3_primary: {
    label: "✅ 主力供货已上线",
    badgeCls:
      "bg-emerald-100 text-emerald-800 ring-emerald-300 dark:bg-emerald-950/80 dark:text-emerald-200 dark:ring-emerald-700",
  },
  gate3_backup: {
    label: "🛡️ 异构热备已上线",
    badgeCls:
      "bg-teal-50 text-teal-800 ring-teal-200 dark:bg-teal-950/60 dark:text-teal-200 dark:ring-teal-800",
  },
  trap_rejected: {
    label: "🚫 排雷淘汰/下架",
    badgeCls:
      "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800",
  },
};

const CATEGORY_LABELS: Record<ProcurementCategory | "all", string> = {
  all: "全部采购立项",
  image: "🖼️ 顶级图片模型",
  video: "🎬 顶级视频模型",
  text: "🧠 旗舰文本模型",
};

function formatTokenVol(n: number | null | undefined): string {
  if (n == null || n <= 0) return "0";
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(0)}M`;
  return `${Math.round(n)}`;
}

function formatReqVol(n: number | null | undefined): string {
  if (n == null || n <= 0) return "";
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M次/天`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万次/天`;
  return `${n.toLocaleString()}次/天`;
}

function formatCompactCny(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 10000) return `${(n / 10000).toFixed(n >= 100000 ? 1 : 2)}万`;
  if (n >= 1000) return Math.round(n).toLocaleString("zh-CN");
  if (n >= 10) return n.toFixed(0);
  return n.toFixed(2).replace(/\.?0+$/, "");
}

function summarizeProcurementNote(note: string): string {
  const s = note.trim();
  if (!s) return "";
  if (s.includes("实况增量入围")) {
    const first = s.split("|")[0]?.trim() || "";
    const paren = s.match(/\(([^)]+)\)/)?.[1] || "";
    const tail = paren
      .split("·")
      .map((x) => x.trim())
      .filter((x) => x && !/^(?:24h实况|日吞吐|公告|\d+次|[\d.]+s)/.test(x));
    return [first, ...tail].filter(Boolean).join(" · ");
  }
  return s;
}

function downloadTextFile(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob(["\ufeff", content], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildInquiryDraft(proj: ProcurementProjectSummary, r: ProcurementCandidateRow, volume: number): string {
  const callUnitLabel = proj.category === "text" ? "元/次" : proj.unitLabel;
  const priceDesc =
    r.kind === "call" && r.effectiveUnitCny != null
      ? `按次 ¥${r.effectiveUnitCny} (${callUnitLabel})`
      : `按量 ¥${r.effectiveUnitCny ?? "?"} / ¥${r.effectiveOutputCny ?? "?"} 每百万 token`;
  return [
    `您好，我们在评估「${proj.title}」（目标型号：${r.rawModel}）的企业级批量 API 采购，预计月采购规模约 ${volume.toLocaleString()}（${proj.unitLabel}口径），用于商业网关长期主备接入。`,
    `目前看到贵站「${r.group}」分组报价为 ${priceDesc}。烦请协助确认：`,
    `1. 真实充值人民币兑率（1 美元额度对应实付人民币）、大额充值阶梯折扣及最低试充门槛；`,
    `2. 不同分辨率/时长/参考图编辑场景是否存在额外 billing_expr 阶梯加价；`,
    `3. 支持的原生接口协议、单客并发/RPM 保底容量及下游商业转售条款；`,
    `4. 确认无误后我们先做 ¥10–¥20 微额试充与三单账单对账，验收通过即切入生产主备流量。`,
  ].join("\n");
}

interface DecisionFormState {
  domain: string;
  isNewManual: boolean;
  stage: ProcurementStage;
  kindOverride: "call" | "token";
  groupOverride: string;
  rawModelOverride: string;
  verifiedUnitCny: string;
  verifiedOutputCny: string;
  verifiedRateCny: string;
  minTopupCny: string;
  payMethods: string;
  testKeyReady: boolean;
  testKeyGroup: string;
  pilotBudgetCny: string;
  billDriftPct: string;
  productionChannelId: string;
  contactOverride: string;
  adminNote: string;
  syncLiveRateOverride: boolean;
}

interface ProjectFormState {
  id: string;
  isNew: boolean;
  modelSlug: string;
  title: string;
  category: ProcurementCategory;
  unitLabel: string;
  officialCallCny: string;
  officialInputCny: string;
  officialOutputCny: string;
  maxCallCny: string;
  maxInputCny: string;
  maxOutputCny: string;
  monthlyVolume: string;
  agentiedStatus: string;
  retailPriceNote: string;
  notes: string;
}

export function AdminProcurementTab({ secret }: { secret: string }) {
  const qc = useQueryClient();
  const [e2eeSummary, setE2eeSummary] = useState<AdminE2eeSummary | null>(null);
  const [e2eeUploading, setE2eeUploading] = useState<{ done: number; total: number; written: number } | null>(null);

  useEffect(() => {
    if (secret) {
      setAdminBearerToken(secret);
      fetchAdminE2eeSummary(secret).then((s) => {
        if (s) setE2eeSummary(s);
      });
    }
  }, [secret]);
  const [catFilter, setCatFilter] = useState<ProcurementCategory | "all">("all");
  const [projectSearch, setProjectSearch] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [stageFilter, setStageFilter] = useState<string>("active");
  const [sortBy, setSortBy] = useState<"default" | "capacity" | "sr24h" | "price" | "score">("capacity");
  const [kindFilter, setKindFilter] = useState<"all" | "call" | "token">("all");
  const [trustedRateOnly, setTrustedRateOnly] = useState(false);
  const [contactOnly, setContactOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(20);
  const [volumeOverride, setVolumeOverride] = useState<string>("");
  const [checkedDomains, setCheckedDomains] = useState<string[]>([]);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [editingDecision, setEditingDecision] = useState<DecisionFormState | null>(null);
  const [editingProject, setEditingProject] = useState<ProjectFormState | null>(null);
  const [inspectingRow, setInspectingRow] = useState<ProcurementCandidateRow | null>(null);
  const [showImportAccountsModal, setShowImportAccountsModal] = useState(false);
  const [importLinesText, setImportLinesText] = useState("");
  const [commonAccUser, setCommonAccUser] = useState("");
  const [commonAccPass, setCommonAccPass] = useState("");
  const [importingAccs, setImportingAccs] = useState(false);
  const [importAccResults, setImportAccResults] = useState<Array<{ domain: string; status: string; detail?: string }> | null>(null);
  const [showAssistedQueueModal, setShowAssistedQueueModal] = useState(false);
  const [assistedScope, setAssistedScope] = useState<"project" | "turnstile" | "email">("project");
  const [assistedEmail, setAssistedEmail] = useState("");
  const [assistedOpenGmail, setAssistedOpenGmail] = useState(true);
  const [assistedItems, setAssistedItems] = useState<AssistedQueueCandidateItem[]>([]);
  const [assistedSelected, setAssistedSelected] = useState<Record<string, boolean>>({});
  const [assistedStatus, setAssistedStatus] = useState<AssistedQueueStatus | null>(null);
  const [assistedLoading, setAssistedLoading] = useState(false);
  const [copiedDom, setCopiedDom] = useState<string>("");
  const [expandedDomain, setExpandedDomain] = useState<string | null>(null);
  const [modelPickQ, setModelPickQ] = useState("");
  const [modelPickHits, setModelPickHits] = useState<RelayCompareModelSearchHit[]>([]);
  const [liveSweepNew, setLiveSweepNew] = useState(false);
  const [creatingDynamic, setCreatingDynamic] = useState(false);

  useEffect(() => {
    if (!editingProject?.isNew) {
      setModelPickHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      searchRelayCompareModels(secret, modelPickQ)
        .then((res) => setModelPickHits(res.items || []))
        .catch(() => setModelPickHits([]));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [editingProject?.isNew, modelPickQ, secret]);

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["admin-procurement", selectedProjectId],
    queryFn: () => fetchAdminProcurement(secret, selectedProjectId || undefined),
    enabled: Boolean(secret),
    staleTime: 10_000,
  });

  const activeProject = data?.activeProject ?? null;

  useEffect(() => {
    if (activeProject && !selectedProjectId) {
      setSelectedProjectId(activeProject.id);
    }
  }, [activeProject, selectedProjectId]);

  useEffect(() => {
    if (activeProject) {
      setVolumeOverride(String(activeProject.monthlyVolume || 10000));
      setCheckedDomains([]);
      setPage(0);
    }
  }, [activeProject?.id]);

  const visibleProjects = useMemo(() => {
    const list = data?.projects ?? [];
    const byCat = catFilter === "all" ? list : list.filter((p) => p.category === catFilter);
    const pq = projectSearch.trim().toLowerCase();
    if (!pq) return byCat;
    return byCat.filter(
      (p) =>
        p.id.toLowerCase().includes(pq) ||
        p.modelSlug.toLowerCase().includes(pq) ||
        p.title.toLowerCase().includes(pq) ||
        p.agentiedStatus.toLowerCase().includes(pq),
    );
  }, [data?.projects, catFilter, projectSearch]);

  const filteredRows = useMemo(() => {
    const rows = data?.rows ?? [];
    const q = search.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (kindFilter !== "all" && r.kind !== kindFilter) return false;
      if (trustedRateOnly && !/L-[AB]/i.test(r.rateGrade || "")) return false;
      if (contactOnly && !r.contact) return false;
      if (
        q &&
        ![
          r.domain,
          r.stationName || "",
          r.group,
          r.rawModel,
          r.tier,
          r.contact,
          r.payMethods,
          r.adminNote,
          r.productionChannelId,
          r.clusterId,
        ]
          .join(" ")
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      switch (stageFilter) {
        case "active":
          return r.stage !== "trap_rejected";
        case "big_scale": {
          if (r.stage === "trap_rejected") return false;
          const pt = r.publicTelemetry;
          const daily = pt?.dailyAvgTokens ?? 0;
          const mSr = pt?.modelPerf24h?.sr ?? 0;
          const mReqs = pt?.modelPerf24h?.reqs ?? 0;
          return daily >= 10e9 || (pt?.perf24hReqs ?? 0) >= 50_000 || (mSr >= 65 && (mReqs >= 1000 || (r.trafficRank ?? 9_999_999) <= 100_000));
        }
        case "sop_only":
          return r.stage !== "trap_rejected" && r.sourceBase !== "market_base";
        case "verified":
          return r.loggedIn || r.stage !== "shortlisted";
        case "gate2":
          return r.stage === "gate2_approved" || r.stage === "pilot_testing";
        case "online":
          return r.stage === "gate3_primary" || r.stage === "gate3_backup";
        case "contact":
          return Boolean(r.contact) && r.stage !== "trap_rejected";
        case "rejected":
          return r.stage === "trap_rejected";
        default:
          return true;
      }
    });
    if (sortBy === "default") return list;
    const throughputTier = (row: ProcurementCandidateRow) => {
      const daily = row.publicTelemetry?.dailyAvgTokens;
      if (daily != null && daily >= 10e9) return 2;
      if (daily != null && daily < 10e9) return 0;
      if ((row.publicTelemetry?.perf24hReqs ?? 0) >= 50_000) return 2;
      return 1;
    };
    return [...list].sort((a, b) => {
      if (sortBy === "score") {
        if (b.score !== a.score) return b.score - a.score;
        return (a.effectiveUnitCny ?? 999_999) - (b.effectiveUnitCny ?? 999_999);
      }
      if (sortBy === "capacity") {
        const ta = throughputTier(a);
        const tb = throughputTier(b);
        if (tb !== ta) return tb - ta;
        const ca = a.publicTelemetry?.capacityScore ?? -1;
        const cb = b.publicTelemetry?.capacityScore ?? -1;
        if (cb !== ca) return cb - ca;
        const da = a.publicTelemetry?.dailyAvgTokens ?? 0;
        const db = b.publicTelemetry?.dailyAvgTokens ?? 0;
        if (db !== da) return db - da;
        const bs = (a.sourceBase === "market_base" ? 1 : 0) - (b.sourceBase === "market_base" ? 1 : 0);
        if (bs !== 0) return bs;
        const ua = a.effectiveUnitCny ?? 999_999;
        const ub = b.effectiveUnitCny ?? 999_999;
        if (ua !== ub) return ua - ub;
        return (a.trafficRank ?? 9_999_999) - (b.trafficRank ?? 9_999_999);
      }
      if (sortBy === "sr24h") {
        const sa = a.publicTelemetry?.modelPerf24h?.sr ?? a.publicTelemetry?.perf24hSr ?? -1;
        const sb = b.publicTelemetry?.modelPerf24h?.sr ?? b.publicTelemetry?.perf24hSr ?? -1;
        if (sb !== sa) return sb - sa;
        return (b.publicTelemetry?.capacityScore ?? -1) - (a.publicTelemetry?.capacityScore ?? -1);
      }
      const ua = a.effectiveUnitCny ?? 999_999;
      const ub = b.effectiveUnitCny ?? 999_999;
      return ua - ub;
    });
  }, [data?.rows, search, stageFilter, sortBy, kindFilter, trustedRateOnly, contactOnly]);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["admin-procurement"] });
    qc.invalidateQueries({ queryKey: ["admin-rate-queue"] });
  };

  const projectMut = useMutation({
    mutationFn: (f: ProjectFormState) =>
      upsertAdminProcurementProject(secret, f.id, {
        modelSlug: f.modelSlug.trim(),
        title: f.title.trim(),
        category: f.category,
        unitLabel: f.unitLabel.trim(),
        officialCallCny: f.officialCallCny ? Number(f.officialCallCny) : null,
        officialInputCny: f.officialInputCny ? Number(f.officialInputCny) : null,
        officialOutputCny: f.officialOutputCny ? Number(f.officialOutputCny) : null,
        maxCallCny: f.maxCallCny ? Number(f.maxCallCny) : null,
        maxInputCny: f.maxInputCny ? Number(f.maxInputCny) : null,
        maxOutputCny: f.maxOutputCny ? Number(f.maxOutputCny) : null,
        monthlyVolume: Math.max(1, Number(f.monthlyVolume) || 10000),
        agentiedStatus: f.agentiedStatus.trim(),
        retailPriceNote: f.retailPriceNote.trim(),
        notes: f.notes.trim(),
      }),
    onSuccess: (res) => {
      setToast({ kind: "ok", text: `已保存采购立项「${res.activeProject?.title ?? ""}」` });
      if (res.activeProject) setSelectedProjectId(res.activeProject.id);
      setEditingProject(null);
      invalidate();
    },
    onError: (e: unknown) => {
      setToast({ kind: "err", text: e instanceof Error ? e.message : "保存立项失败" });
    },
  });

  const deleteProjectMut = useMutation({
    mutationFn: (pid: string) => deleteAdminProcurementProject(secret, pid),
    onSuccess: (res) => {
      setToast({ kind: "ok", text: "已移除该采购立项" });
      setSelectedProjectId(res.activeProject?.id ?? "");
      setEditingProject(null);
      invalidate();
    },
  });

  const decisionMut = useMutation({
    mutationFn: (f: DecisionFormState) =>
      upsertAdminProcurementDecision(secret, activeProject!.id, f.domain, {
        stage: f.stage,
        kindOverride: f.kindOverride,
        groupOverride: f.groupOverride.trim() || null,
        rawModelOverride: f.rawModelOverride.trim() || null,
        verifiedUnitCny: f.verifiedUnitCny !== "" ? Number(f.verifiedUnitCny) : null,
        verifiedOutputCny: f.verifiedOutputCny !== "" ? Number(f.verifiedOutputCny) : null,
        verifiedRateCny: f.verifiedRateCny !== "" ? Number(f.verifiedRateCny) : null,
        minTopupCny: f.minTopupCny !== "" ? Number(f.minTopupCny) : null,
        payMethods: f.payMethods.trim() || null,
        testKeyReady: f.testKeyReady,
        testKeyGroup: f.testKeyGroup.trim() || null,
        pilotBudgetCny: f.pilotBudgetCny !== "" ? Number(f.pilotBudgetCny) : null,
        billDriftPct: f.billDriftPct !== "" ? Number(f.billDriftPct) : null,
        productionChannelId: f.productionChannelId.trim() || null,
        contactOverride: f.contactOverride.trim() || null,
        adminNote: f.adminNote.trim() || null,
        syncLiveRateOverride: f.syncLiveRateOverride,
      }),
    onSuccess: (_, f) => {
      setToast({
        kind: "ok",
        text: `已更新供应商 ${f.domain} 采购状态为「${STAGE_META[f.stage].label}」${f.syncLiveRateOverride ? "（已同步全站 L-A 实时汇率）" : ""}`,
      });
      setEditingDecision(null);
      invalidate();
    },
    onError: (e: unknown) => {
      setToast({ kind: "err", text: e instanceof Error ? e.message : "保存供应商状态失败" });
    },
  });

  const resetDecisionMut = useMutation({
    mutationFn: (domain: string) => deleteAdminProcurementDecision(secret, activeProject!.id, domain),
    onSuccess: (_, dom) => {
      setToast({ kind: "ok", text: `已重置 ${dom} 至 SOP 原始基线` });
      setEditingDecision(null);
      invalidate();
    },
  });

  const batchMut = useMutation({
    mutationFn: (p: { stage: ProcurementStage; pilotBudgetCny?: number }) =>
      batchAdminProcurementStage(secret, {
        projectId: activeProject!.id,
        domains: checkedDomains,
        stage: p.stage,
        pilotBudgetCny: p.pilotBudgetCny,
      }),
    onSuccess: (res) => {
      setToast({ kind: "ok", text: `已批量更新 ${res.updatedCount} 家供应商状态` });
      setCheckedDomains([]);
      invalidate();
    },
    onError: (e: unknown) => {
      setToast({ kind: "err", text: e instanceof Error ? e.message : "批量操作失败" });
    },
  });

  const simVolume = Math.max(0, Number(volumeOverride) || activeProject?.monthlyVolume || 0);
  const selectedRows = useMemo(
    () => (data?.rows ?? []).filter((r) => checkedDomains.includes(r.domain)),
    [data?.rows, checkedDomains],
  );

  const openEditDecision = (r: ProcurementCandidateRow) => {
    setEditingDecision({
      domain: r.domain,
      isNewManual: false,
      stage: r.stage,
      kindOverride: r.kind,
      groupOverride: r.group,
      rawModelOverride: r.rawModel,
      verifiedUnitCny: r.effectiveUnitCny != null ? String(r.effectiveUnitCny) : "",
      verifiedOutputCny: r.effectiveOutputCny != null ? String(r.effectiveOutputCny) : "",
      verifiedRateCny: r.walletRate != null ? String(r.walletRate) : "",
      minTopupCny: r.minTopupCny != null ? String(r.minTopupCny) : "",
      payMethods: r.payMethods === "待核" ? "" : r.payMethods,
      testKeyReady: r.testKeyReady,
      testKeyGroup: r.testKeyGroup,
      pilotBudgetCny: r.pilotBudgetCny != null ? String(r.pilotBudgetCny) : "20",
      billDriftPct: r.billDriftPct != null ? String(r.billDriftPct) : "",
      productionChannelId: r.productionChannelId,
      contactOverride: r.contact,
      adminNote: r.adminNote,
      syncLiveRateOverride: false,
    });
  };

  const openNewManualDecision = () => {
    setEditingDecision({
      domain: "",
      isNewManual: true,
      stage: "stage25_verified",
      kindOverride: activeProject?.category === "text" ? "token" : "call",
      groupOverride: "default",
      rawModelOverride: activeProject?.modelSlug || "",
      verifiedUnitCny: "",
      verifiedOutputCny: "",
      verifiedRateCny: "1",
      minTopupCny: "10",
      payMethods: "alipay, wechat",
      testKeyReady: false,
      testKeyGroup: "",
      pilotBudgetCny: "20",
      billDriftPct: "",
      productionChannelId: "",
      contactOverride: "",
      adminNote: "",
      syncLiveRateOverride: false,
    });
  };

  const openProjectEditor = (proj: ProcurementProjectSummary | null) => {
    if (!proj) {
      setEditingProject({
        id: "",
        isNew: true,
        modelSlug: "",
        title: "",
        category: "image",
        unitLabel: "元/张",
        officialCallCny: "",
        officialInputCny: "",
        officialOutputCny: "",
        maxCallCny: "",
        maxInputCny: "",
        maxOutputCny: "",
        monthlyVolume: "20000",
        agentiedStatus: "待上新评估",
        retailPriceNote: "",
        notes: "",
      });
    } else {
      setEditingProject({
        id: proj.id,
        isNew: false,
        modelSlug: proj.modelSlug,
        title: proj.title,
        category: proj.category,
        unitLabel: proj.unitLabel,
        officialCallCny: proj.officialCallCny != null ? String(proj.officialCallCny) : "",
        officialInputCny: proj.officialInputCny != null ? String(proj.officialInputCny) : "",
        officialOutputCny: proj.officialOutputCny != null ? String(proj.officialOutputCny) : "",
        maxCallCny: proj.maxCallCny != null ? String(proj.maxCallCny) : "",
        maxInputCny: proj.maxInputCny != null ? String(proj.maxInputCny) : "",
        maxOutputCny: proj.maxOutputCny != null ? String(proj.maxOutputCny) : "",
        monthlyVolume: String(proj.monthlyVolume),
        agentiedStatus: proj.agentiedStatus,
        retailPriceNote: proj.retailPriceNote,
        notes: proj.notes,
      });
    }
  };

  const exportGate2Yaml = () => {
    if (!activeProject) return;
    const targets =
      selectedRows.length > 0
        ? selectedRows
        : (data?.rows ?? []).filter((r) => r.stage === "gate2_approved" || r.stage === "stage25_verified");
    const totalBudget = targets.reduce((acc, r) => acc + (r.pilotBudgetCny ?? 20), 0);
    const yaml = [
      `# Enterprise AI API Procurement - Gate 2 Pilot Authorization`,
      `gate: 2`,
      `gate_name: "pilot_recharge_authorization"`,
      `project_id: "${activeProject.id}"`,
      `run_id: "${activeProject.runId}"`,
      `approved: true`,
      `approver: "admin@agentied.work"`,
      `approved_at: "${new Date().toISOString()}"`,
      `authorized_pilot_budget_cny: ${totalBudget.toFixed(1)}`,
      `approved_domains:`,
      ...targets.map((r) => `  - "${r.domain}"`),
      `notes: "Exported from RelayPrice Admin Procurement Center (${activeProject.title})"`,
    ].join("\n");
    downloadTextFile(`gate-2-${activeProject.id}.yaml`, yaml);
  };

  const exportBatchInquiries = () => {
    if (!activeProject || !selectedRows.length) return;
    const txt = selectedRows
      .map(
        (r) =>
          `=== ${r.domain} (${r.contact || "站内工单"}) ===\n${buildInquiryDraft(activeProject, r, simVolume || 10000)}`,
      )
      .join("\n\n");
    downloadTextFile(`${activeProject.id}-采购询价草稿.txt`, txt);
  };

  const exportBillXrayCsv = () => {
    if (!activeProject) return;
    const targets = selectedRows.length > 0 ? selectedRows : filteredRows.slice(0, 20);
    const header =
      "站点,当前状态,目标分组,上游型号,核定单价,实付充值(元),到账额度,测试接口,实测输出规格/像素,耗时ms,扣前额度,扣后额度,单次实扣(元),三单漂移率(%),本站渠道号,备注";
    const lines = targets.map((r) =>
      [
        r.domain,
        STAGE_META[r.stage].label,
        r.group,
        r.rawModel,
        r.effectiveUnitCny ?? "",
        r.pilotBudgetCny ?? "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        r.billDriftPct ?? "",
        r.productionChannelId,
        (r.adminNote || "").replace(/,/g, "；"),
      ].join(","),
    );
    downloadTextFile(`${activeProject.id}-BillXRay三单对账表.csv`, [header, ...lines].join("\r\n"));
  };

  return (
    <div className="space-y-4">
      {toast && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-2.5 text-xs font-medium ${
            toast.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
              : "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200"
          }`}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top Category Bar & Unified Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/85 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
          {(["all", "image", "video", "text"] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCatFilter(cat)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${
                catFilter === cat
                  ? "bg-white text-blue-600 shadow-xs dark:bg-slate-900 dark:text-blue-400"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
              }`}
            >
              {CATEGORY_LABELS[cat]}
              <span className="ml-1.5 font-mono text-[11px] opacity-75 tnum">
                {cat === "all"
                  ? (data?.projects.length ?? 0)
                  : (data?.projects.filter((p) => p.category === cat).length ?? 0)}
              </span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              value={projectSearch}
              onChange={(e) => setProjectSearch(e.target.value)}
              placeholder="筛选立项 (claude / deepseek / wan)..."
              className="w-52 rounded-xl border border-slate-200 bg-slate-50/80 py-1.5 pr-3 pl-8 text-xs focus:border-blue-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800"
            />
          </div>
          <button
            type="button"
            onClick={() => openProjectEditor(null)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
          >
            <Plus className="h-3.5 w-3.5" />
            新建模型采购立项
          </button>
          <button
            type="button"
            onClick={async () => {
              setShowAssistedQueueModal(true);
              setAssistedLoading(true);
              try {
                const projUnlogged = (data?.rows ?? []).filter((r) => !r.loggedIn).slice(0, 40).map((r) => r.domain);
                const res = await fetchAssistedOnboardingQueue(secret, {
                  domains: assistedScope === "project" && projUnlogged.length > 0 ? projUnlogged : undefined,
                  email: assistedEmail,
                });
                const filtered = res.items.filter((it) => {
                  if (assistedScope === "turnstile") return it.category.startsWith("TURNSTILE");
                  if (assistedScope === "email") return it.category === "EMAIL_ONLY";
                  return !it.loggedIn;
                });
                setAssistedItems(filtered);
                const sel: Record<string, boolean> = {};
                filtered.slice(0, 12).forEach((it) => {
                  sel[it.domain] = true;
                });
                setAssistedSelected(sel);
                setAssistedStatus(res.queueState);
                if (res.defaultEmail) setAssistedEmail(res.defaultEmail);
              } catch (e: unknown) {
                setToast({
                  kind: "err",
                  text: e instanceof Error ? e.message : "加载半自动队列失败（请确认 8791 本地桥接运行中）",
                });
              } finally {
                setAssistedLoading(false);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs font-semibold text-blue-700 transition-colors hover:bg-blue-100/80 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
            title="我准备好全部账号/邮箱/密码并自动填表+保存+建Key，你只需在弹出窗里点一下人机验证和注册"
          >
            <Sparkles className="h-3.5 w-3.5" />
            半自动合作开户队列
          </button>
          <label
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
              e2eeUploading
                ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200"
                : e2eeSummary && e2eeSummary.total > 0
                  ? "border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-200"
                  : "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-200"
            }`}
            title="在浏览器本地用你的账号 E2EE 密钥（AES-256-GCM）加密后批量同步到云端 D1，服务器零明文，多设备站内开窗自动免登"
          >
            <input
              type="file"
              accept=".json,application/json"
              className="hidden"
              disabled={Boolean(e2eeUploading)}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                try {
                  const text = await file.text();
                  const parsed = JSON.parse(text) as E2eeSitePayload[] | { items?: E2eeSitePayload[] };
                  const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
                  if (items.length === 0) {
                    setToast({ kind: "err", text: "文件里未找到有效的站点账号数组" });
                    return;
                  }
                  setE2eeUploading({ done: 0, total: items.length, written: 0 });
                  const res = await batchEncryptAndUploadAdminVault(secret, items, (done, total, written) => {
                    setE2eeUploading({ done, total, written });
                  });
                  setE2eeUploading(null);
                  if (res.error === "vault_key_locked") {
                    setToast({
                      kind: "err",
                      text: "当前浏览器会话未解锁账号 E2EE 密钥：请先用管理员账号重新登录一次后再点上传（明文永不离开浏览器）",
                    });
                    return;
                  }
                  const fresh = await fetchAdminE2eeSummary(secret);
                  if (fresh) setE2eeSummary(fresh);
                  setToast({
                    kind: res.ok ? "ok" : "err",
                    text: res.ok
                      ? `✅ 已在浏览器端 AES-256-GCM 加密并同步 ${res.written.toLocaleString()} 个站点到云端 E2EE 库（零明文），站内开窗现已全自动免登`
                      : `已同步 ${res.written} 个站点，但有 ${res.failedBatches} 个分片失败，可重试覆盖`,
                  });
                } catch (err: unknown) {
                  setE2eeUploading(null);
                  setToast({ kind: "err", text: err instanceof Error ? err.message : "解析或加密上传失败" });
                }
              }}
            />
            <KeyRound className="h-3.5 w-3.5" />
            {e2eeUploading
              ? `🔐 加密同步 ${e2eeUploading.done}/${e2eeUploading.total}...`
              : e2eeSummary && e2eeSummary.total > 0
                ? `🔐 云端E2EE: ${e2eeSummary.total.toLocaleString()}站 (${e2eeSummary.withCookies}Cookie)`
                : "🔐 加密同步本地采购库"}
          </label>
          <button
            type="button"
            onClick={() => {
              setImportAccResults(null);
              setShowImportAccountsModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            title="导入你在各站点已注册好的账号密码，自动批量登录并同步报价后台"
          >
            <KeyRound className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            导入 / 试登已有账号
          </button>
          {activeProject && (
            <button
              type="button"
              onClick={() => openProjectEditor(activeProject)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Edit3 className="h-3.5 w-3.5 text-slate-500" />
              维护立项参数
            </button>
          )}
          <button
            type="button"
            onClick={() => refetch()}
            disabled={isFetching}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
            刷新
          </button>
        </div>
      </div>

      {/* Project Cards Selector */}
      {isLoading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          正在加载全品类 SOP 采购立项与候选池...
        </div>
      ) : (
        <div className="grid max-h-[300px] grid-cols-1 gap-2.5 overflow-y-auto pr-1 md:grid-cols-2 xl:grid-cols-4">
          {visibleProjects.map((p) => {
            const isSel = activeProject?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedProjectId(p.id)}
                className={`rounded-xl border p-3.5 text-left transition-all ${
                  isSel
                    ? "border-blue-600 bg-blue-50/50 ring-1 ring-blue-500/30 dark:border-blue-400 dark:bg-blue-950/30"
                    : "border-slate-200/85 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {p.category === "image" ? "生图" : p.category === "video" ? "视频" : "文本"} · {p.modelSlug}
                  </span>
                  {(p.counts.primary > 0 || p.counts.backup > 0) && (
                    <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      线上 {p.counts.primary}主/{p.counts.backup}备
                    </span>
                  )}
                </div>
                <div className="mt-1.5 line-clamp-1 text-[13.5px] font-bold text-slate-900 dark:text-slate-100">
                  {p.title}
                </div>
                <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-1 text-xs tabular-nums">
                  <span className="flex flex-wrap items-baseline gap-1">
                    {p.lowestUnitCny != null ? (
                      <>
                        <span>
                          最低入围{" "}
                          <strong className="text-blue-600 dark:text-blue-400">
                            ¥{p.lowestUnitCny}
                          </strong>{" "}
                          <span className="text-[11px] text-slate-400">{p.unitLabel}</span>
                        </span>
                        {p.category === "text" && p.lowestCallUnitCny != null && (
                          <span className="rounded bg-amber-50 px-1 py-0.5 text-[10.5px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                            按次 ¥{p.lowestCallUnitCny}/次
                          </span>
                        )}
                      </>
                    ) : p.category === "text" && p.lowestCallUnitCny != null ? (
                      <span>
                        按次最低{" "}
                        <strong className="text-amber-600 dark:text-amber-400">
                          ¥{p.lowestCallUnitCny}
                        </strong>{" "}
                        <span className="text-[11px] text-slate-400">元/次</span>
                      </span>
                    ) : (
                      <span>
                        最低入围{" "}
                        <strong className="text-blue-600 dark:text-blue-400">待核</strong>{" "}
                        <span className="text-[11px] text-slate-400">{p.unitLabel}</span>
                      </span>
                    )}
                  </span>
                  <span className="text-[11px] text-slate-500 tnum">
                    选站 {Math.max(p.counts.total, p.activeStationsCount).toLocaleString()} · SOP {p.counts.sopCore ?? p.counts.total} · 已核 {p.counts.verified}
                  </span>
                </div>
                <div className="mt-1 line-clamp-1 text-[11px] text-slate-500 dark:text-slate-400">
                  {p.agentiedStatus}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Active Project Detail & Workbench */}
      {activeProject && (
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          {/* Header & TCO Simulator */}
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4 dark:border-slate-800">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">{activeProject.title}</h2>
                <a
                  href={`/model/${encodeURIComponent(activeProject.modelSlug)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700 hover:underline dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
                >
                  查看比价网公开页 <ExternalLink className="h-3 w-3" />
                </a>
                <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 ring-1 ring-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800">
                  选站同源升级底座 · 管理员进货视角 ({activeProject.counts.total.toLocaleString()} 站)
                </span>
                <span className="text-xs text-slate-400">SOP Run: {activeProject.runId}</span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                <b>现网状态：</b>
                {activeProject.agentiedStatus}
                {activeProject.retailPriceNote ? ` · ${activeProject.retailPriceNote}` : ""}
                {activeProject.notes ? ` · 备注：${activeProject.notes}` : ""}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs dark:bg-slate-800/70">
              <label className="flex items-center gap-1.5 font-medium">
                月采购量模拟：
                <input
                  type="number"
                  min="0"
                  value={volumeOverride}
                  onChange={(e) => setVolumeOverride(e.target.value)}
                  className="w-24 rounded-lg border border-slate-300 bg-white px-2 py-1 tabular-nums dark:border-slate-700 dark:bg-slate-900"
                />
                <span className="opacity-70">({activeProject.unitLabel.replace("元/", "")})</span>
              </label>
              {activeProject.category === "text" && activeProject.officialInputCny != null ? (
                <span>
                  官方基准（选站同步）：
                  <b>
                    入 ¥{Number(activeProject.officialInputCny.toFixed(2))} / 出 ¥
                    {Number((activeProject.officialOutputCny ?? activeProject.officialInputCny).toFixed(2))}
                  </b>{" "}
                  /M（8:2 月估{" "}
                  <b>
                    ¥
                    {Math.round(
                      simVolume *
                        (activeProject.officialInputCny * 0.8 +
                          (activeProject.officialOutputCny ?? activeProject.officialInputCny) * 0.2),
                    ).toLocaleString("zh-CN")}
                  </b>
                  ）
                </span>
              ) : activeProject.officialCallCny != null ? (
                <span>
                  官方/现网基准：<b>¥{activeProject.officialCallCny}</b>（月{" "}
                  <b>¥{Math.round(simVolume * activeProject.officialCallCny).toLocaleString("zh-CN")}</b>）
                </span>
              ) : null}
              {activeProject.category === "text" && activeProject.maxInputCny != null ? (
                <span className="text-slate-600 dark:text-slate-300">
                  进货限价：<b>≤ ¥{activeProject.maxInputCny}/{activeProject.maxOutputCny ?? "?"}</b> /M
                </span>
              ) : activeProject.category !== "text" && activeProject.maxCallCny != null ? (
                <span className="text-slate-600 dark:text-slate-300">
                  进货限价：<b>≤ ¥{activeProject.maxCallCny}</b>
                </span>
              ) : null}
              {activeProject.lowestUnitCny != null && activeProject.category !== "text" && (
                <span className="text-emerald-700 dark:text-emerald-300">
                  最低候选月费：<b>¥{(simVolume * activeProject.lowestUnitCny).toFixed(0)}</b>
                </span>
              )}
            </div>
          </div>

          {/* Traps Alert Collapsible */}
          {activeProject.traps && activeProject.traps.length > 0 && (
            <details className="rounded-xl border border-rose-200 bg-rose-50/50 p-3 text-xs dark:border-rose-900/60 dark:bg-rose-950/20">
              <summary className="cursor-pointer font-semibold text-rose-700 dark:text-rose-300">
                <ShieldAlert className="mr-1 inline h-4 w-4" />
                已拦截价格/目录陷阱（{activeProject.traps.length} 项）— 点击展开核查详情
              </summary>
              <div className="mt-2 grid gap-2 md:grid-cols-2">
                {activeProject.traps.map((t) => (
                  <div key={t.domain} className="rounded-lg border border-rose-200/70 bg-white p-2.5 dark:border-rose-900/40 dark:bg-slate-900">
                    <div className="font-bold">{t.domain} · 表面：{t.surfaceQuote}</div>
                    <div className="mt-0.5 text-slate-600 dark:text-slate-300">{t.realFinding}</div>
                    <div className="mt-0.5 font-semibold text-rose-600">{t.action}</div>
                  </div>
                ))}
              </div>
            </details>
          )}

          {/* Selection-Base Upgrade Filter Bar (Business Lens Switcher + Selection Controls) */}
          <div className="space-y-2 rounded-xl border border-slate-200/85 bg-slate-50/60 p-2.5 dark:border-slate-800 dark:bg-slate-800/35">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  ["active", `🌐 选站同源全库 (${(activeProject.counts.total - activeProject.counts.rejected).toLocaleString()})`],
                  ["sop_only", `🎯 采购严选 (${(data?.rows ?? []).filter((x) => x.sourceBase !== "market_base" && x.stage !== "trap_rejected").length})`],
                  ["verified", `🔐 已登/已核 (${activeProject.counts.verified})`],
                  [
                    "big_scale",
                    `🔥 日≥10B/大盘 (${(data?.rows ?? []).filter((x) => {
                      if (x.stage === "trap_rejected") return false;
                      const pt = x.publicTelemetry;
                      return (
                        (pt?.dailyAvgTokens ?? 0) >= 10e9 ||
                        (pt?.perf24hReqs ?? 0) >= 50_000 ||
                        ((pt?.modelPerf24h?.sr ?? 0) >= 65 &&
                          ((pt?.modelPerf24h?.reqs ?? 0) >= 1000 || (x.trafficRank ?? 9_999_999) <= 100_000))
                      );
                    }).length})`,
                  ],
                  ["gate2", `🧪 试充 (${activeProject.counts.gate2Approved})`],
                  ["online", `✅ 已上线 (${activeProject.counts.primary + activeProject.counts.backup})`],
                  ["rejected", `🚫 淘汰 (${activeProject.counts.rejected})`],
                  ["all", `全部 (${activeProject.counts.total.toLocaleString()})`],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setStageFilter(id!);
                      setPage(0);
                    }}
                    className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                      stageFilter === id
                        ? "bg-blue-600 text-white shadow-2xs"
                        : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const picked =
                      checkedDomains.length > 0
                        ? checkedDomains.slice(0, 6).map((dom) => ({ domain: dom, name: dom }))
                        : filteredRows
                            .filter((x) => x.stage !== "trap_rejected")
                            .slice(0, 4)
                            .map((x) => ({ domain: x.domain, name: x.domain }));
                    if (picked.length > 0) {
                      appStore.openMultiWorkspace(picked, picked.length <= 2 ? "split2" : "grid4", true);
                    }
                  }}
                  disabled={checkedDomains.length === 0 && filteredRows.filter((x) => x.stage !== "trap_rejected").length === 0}
                  className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-2.5 py-1 text-xs font-bold text-white shadow-2xs hover:bg-teal-700 disabled:opacity-40"
                  title={
                    checkedDomains.length > 0
                      ? `在站内 4 窗同屏并行打开你已勾选的 ${Math.min(6, checkedDomains.length)} 家候选站（配右侧密码本）`
                      : "在站内 4 窗同屏并行打开排名前 4 家候选站（先勾选复选框可指定打开哪几家）"
                  }
                >
                  <Grid2x2 className="h-3.5 w-3.5" />
                  {checkedDomains.length > 0 ? `站内同屏 (${Math.min(6, checkedDomains.length)}家)` : "前4家4窗同屏"}
                </button>
                <button
                  type="button"
                  onClick={openNewManualDecision}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
                >
                  <Plus className="h-3.5 w-3.5" />
                  录入
                </button>
                <button
                  type="button"
                  disabled={!checkedDomains.length || batchMut.isPending}
                  onClick={() => batchMut.mutate({ stage: "gate2_approved", pilotBudgetCny: 20 })}
                  className="rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-40 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
                >
                  试充 ({checkedDomains.length})
                </button>
                <button
                  type="button"
                  disabled={!checkedDomains.length || batchMut.isPending}
                  onClick={() => batchMut.mutate({ stage: "trap_rejected" })}
                  className="rounded-lg border border-rose-200 bg-white px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-40 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300"
                >
                  淘汰
                </button>
                <button
                  type="button"
                  onClick={exportGate2Yaml}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
                >
                  <Download className="h-3 w-3" />
                  gate2
                </button>
                <button
                  type="button"
                  disabled={!checkedDomains.length}
                  onClick={exportBatchInquiries}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900"
                >
                  询价 ({checkedDomains.length})
                </button>
                <button
                  type="button"
                  onClick={exportBillXrayCsv}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
                >
                  对账CSV
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(0);
                  }}
                  placeholder="搜域名 / 站名 / 分组 / 渠道号 / 备注..."
                  className="w-60 rounded-lg border border-slate-200 bg-white py-1 pr-3 pl-8 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>

              <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-900">
                {(
                  [
                    ["all", "全计费"],
                    ["token", "按量"],
                    ["call", "按次"],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      setKindFilter(k);
                      setPage(0);
                    }}
                    className={`rounded-md px-2 py-0.5 font-medium ${
                      kindFilter === k
                        ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                        : "text-slate-600 dark:text-slate-400"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => {
                  setTrustedRateOnly((v) => !v);
                  setPage(0);
                }}
                className={`rounded-lg border px-2 py-1 text-[11px] font-medium ${
                  trustedRateOnly
                    ? "border-emerald-400 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                }`}
              >
                仅看 L-A/L-B 汇率
              </button>

              <button
                type="button"
                onClick={() => {
                  setContactOnly((v) => !v);
                  setPage(0);
                }}
                className={`rounded-lg border px-2 py-1 text-[11px] font-medium ${
                  contactOnly
                    ? "border-blue-400 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                    : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                }`}
              >
                有商务联系
              </button>

              <select
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as "default" | "capacity" | "sr24h" | "price" | "score");
                  setPage(0);
                }}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                title="切换供应商排序维度"
              >
                <option value="capacity">🔥 排序：承压吞吐 + 严选优先</option>
                <option value="score">⭐ 排序：选站综合推荐分</option>
                <option value="price">💰 排序：核定单价（低→高）</option>
                <option value="sr24h">✅ 排序：24h成功率（高→低）</option>
                <option value="default">📋 排序：默认阶段+严选</option>
              </select>

              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value) as 20 | 50 | 100);
                  setPage(0);
                }}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                title="每页显示行数"
              >
                <option value={20}>20条/页</option>
                <option value={50}>50条/页</option>
                <option value={100}>100条/页</option>
              </select>
            </div>
          </div>

          {/* Suppliers Table (Hierarchical L1 scan + L2 progressive disclosure) */}
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full min-w-[980px] text-left text-xs leading-5 [&_td]:px-3 [&_td]:py-2.5 [&_th]:px-3 [&_th]:py-2">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/90 text-[11.5px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
                  <th className="w-8">
                    <input
                      type="checkbox"
                      checked={
                        filteredRows.slice(page * pageSize, page * pageSize + pageSize).length > 0 &&
                        filteredRows
                          .slice(page * pageSize, page * pageSize + pageSize)
                          .every((r) => checkedDomains.includes(r.domain))
                      }
                      onChange={(e) => {
                        const pageDoms = filteredRows.slice(page * pageSize, page * pageSize + pageSize).map((r) => r.domain);
                        if (e.target.checked) {
                          setCheckedDomains((prev) => [...new Set([...prev, ...pageDoms])]);
                        } else {
                          setCheckedDomains((prev) => prev.filter((d) => !pageDoms.includes(d)));
                        }
                      }}
                    />
                  </th>
                  <th className="w-[215px]">选站身份 · 采购阶段</th>
                  <th className="w-[225px]">实付报价 · 月估 ({simVolume.toLocaleString()})</th>
                  <th className="w-[185px]">汇率 · 起充 &amp; 账号</th>
                  <th>承压 · 24h 实测 &amp; 选站可信</th>
                  <th className="w-[240px] text-right">操作 · 备注</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.slice(page * pageSize, page * pageSize + pageSize).map((r) => {
                  const stMeta = STAGE_META[r.stage] || STAGE_META.shortlisted;
                  const rating = getUnifiedRating(r.score, r.verifLevel || "L0", r.grade || undefined);
                  const shieldState = resolveAuthenticityShield({
                    verifLevel: r.verifLevel || "L0",
                    modelSlug: activeProject.modelSlug,
                  });
                  const callUnitLabel = activeProject.category === "text" ? "元/次" : activeProject.unitLabel;
                  const estMonth =
                    r.kind === "call" && r.effectiveUnitCny != null
                      ? activeProject.category === "text"
                        ? null
                        : r.effectiveUnitCny * simVolume
                      : r.kind === "token" && r.effectiveUnitCny != null
                        ? (r.effectiveUnitCny * 0.8 + (r.effectiveOutputCny ?? r.effectiveUnitCny) * 0.2) * simVolume
                        : null;
                  const isExpanded = expandedDomain === r.domain;
                  const shortNote = summarizeProcurementNote(r.adminNote || "");
                  const capScore = r.publicTelemetry?.capacityScore;
                  const dailyAvg = r.publicTelemetry?.dailyAvgTokens;
                  const mPerf = r.publicTelemetry?.modelPerf24h;
                  const annCount = r.publicTelemetry?.annCount;
                  const hasExtraL2 = Boolean(
                    r.adminNote ||
                      (r.verifiedNote && r.verifiedNote !== r.adminNote) ||
                      r.contact ||
                      r.publicTelemetry?.modelWeekTokens != null ||
                      r.trafficRank != null ||
                      mPerf?.recentBars?.length,
                  );

                  return (
                    <Fragment key={r.domain}>
                      <tr
                        className={`border-t border-slate-100 align-top transition-colors hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/30 ${
                          r.stage === "trap_rejected" ? "opacity-55 bg-rose-50/30 dark:bg-rose-950/15" : ""
                        } ${isExpanded ? "bg-blue-50/25 dark:bg-blue-950/15" : ""}`}
                      >
                        <td className="pt-3">
                          <input
                            type="checkbox"
                            checked={checkedDomains.includes(r.domain)}
                            onChange={() =>
                              setCheckedDomains((prev) =>
                                prev.includes(r.domain) ? prev.filter((d) => d !== r.domain) : [...prev, r.domain],
                              )
                            }
                          />
                        </td>

                        {/* Col 1: Selection Identity (upgraded shared base) + Admin Stage */}
                        <td>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <a
                              href={`/site/${encodeURIComponent(r.domain)}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[13px] font-bold text-blue-600 hover:underline dark:text-blue-300"
                              title={r.stationName ? `${r.stationName} (${r.domain})` : r.domain}
                            >
                              {r.domain}
                            </a>
                            <span
                              className={`rounded px-1 py-[1px] text-[10px] font-semibold tabular-nums ${
                                rating.tone === "warn"
                                  ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                  : rating.tone === "verified"
                                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                    : "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                              }`}
                              title={rating.tooltip}
                            >
                              {rating.badgeText}
                            </span>
                            {r.productionChannelId && (
                              <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
                                {r.productionChannelId}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1 text-[10.5px]">
                            <span className={`inline-flex items-center rounded px-1.5 py-[1px] font-semibold ring-1 ${stMeta.badgeCls}`}>
                              {stMeta.label}
                            </span>
                            <AuthenticityShieldPill state={shieldState} />
                            <span className="text-slate-400">
                              {r.sourceBase === "market_base" ? "选站同源" : r.rank > 0 ? `#${r.rank}` : r.isManualEntry ? "手录" : "SOP"}
                            </span>
                          </div>
                        </td>

                        {/* Col 2: Price + Monthly TCO + Benchmark Delta (unified priority) */}
                        <td className="tabular-nums">
                          <div className="flex flex-wrap items-baseline gap-1.5">
                            <span
                              className={`rounded px-1 py-[1px] text-[10px] font-bold ${
                                r.kind === "call"
                                  ? "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300"
                                  : "bg-blue-100 text-blue-800 dark:bg-blue-950/70 dark:text-blue-300"
                              }`}
                            >
                              {r.kind === "call" ? "按次" : "按量"}
                            </span>
                            {r.kind === "call" ? (
                              <strong className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                                {r.effectiveUnitCny != null ? `¥${r.effectiveUnitCny}` : "待核"}
                                <span className="ml-0.5 text-[10.5px] font-normal text-slate-400">
                                  {callUnitLabel.replace("元/", "/")}
                                </span>
                              </strong>
                            ) : (
                              <strong className="text-[13px] font-bold text-slate-900 dark:text-white">
                                ¥{r.effectiveUnitCny ?? "?"}/{r.effectiveOutputCny ?? "?"}
                                <span className="ml-0.5 text-[10.5px] font-normal text-slate-400">/M</span>
                              </strong>
                            )}
                            {estMonth != null ? (
                              <span
                                className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200"
                                title={`精确月估 ¥${Math.round(estMonth).toLocaleString("zh-CN")}/月`}
                              >
                                · 月¥{formatCompactCny(estMonth)}
                              </span>
                            ) : r.kind === "call" && activeProject.category === "text" ? (
                              <span className="text-[10.5px] text-amber-700 dark:text-amber-300">按次另算</span>
                            ) : null}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                            <code className="max-w-[100px] truncate rounded bg-slate-100 px-1 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-200" title={r.group}>
                              {r.group}
                            </code>
                            <span className="max-w-[115px] truncate font-mono text-[10.5px]" title={r.rawModel}>
                              {r.rawModel}
                            </span>
                            {r.discountPct != null && (
                              <span
                                className={`font-semibold ${
                                  r.discountPct >= 0
                                    ? "text-emerald-700 dark:text-emerald-300"
                                    : "text-amber-700 dark:text-amber-300"
                                }`}
                                title={
                                  activeProject.category === "text" && activeProject.officialInputCny != null
                                    ? `对比官方基准（入 ¥${Number(activeProject.officialInputCny.toFixed(2))} / 出 ¥${Number((activeProject.officialOutputCny ?? activeProject.officialInputCny).toFixed(2))}，按 8:2 折算）`
                                    : activeProject.officialCallCny != null
                                      ? `对比官方/现网基准 ¥${activeProject.officialCallCny}`
                                      : undefined
                                }
                              >
                                {r.discountPct >= 0 ? `较官方省${r.discountPct}%` : `较官方高${Math.abs(r.discountPct)}%`}
                              </span>
                            )}
                            {(() => {
                              if (r.effectiveUnitCny == null) return null;
                              const maxCap =
                                r.kind === "call"
                                  ? activeProject.maxCallCny
                                  : activeProject.maxInputCny;
                              if (maxCap == null || maxCap <= 0) return null;
                              const overCap = r.effectiveUnitCny > maxCap;
                              return (
                                <span
                                  className={`rounded px-1 py-[0.5px] text-[10px] font-medium ${
                                    overCap
                                      ? "bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300"
                                      : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                                  }`}
                                  title={`对比本项目进货上限（≤ ¥${maxCap}）`}
                                >
                                  {overCap ? `超限价>¥${maxCap}` : "限价内"}
                                </span>
                              );
                            })()}
                          </div>
                          {(r.pilotBudgetCny != null || r.billVerdict) && (
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10.5px]">
                              {r.pilotBudgetCny != null && (
                                <span className="text-amber-700 dark:text-amber-300">试充¥{r.pilotBudgetCny}</span>
                              )}
                              {r.billVerdict && (
                                <span
                                  className={`font-semibold ${
                                    r.billVerdict === "PASS"
                                      ? "text-emerald-600"
                                      : r.billVerdict === "CONDITIONAL"
                                        ? "text-amber-600"
                                        : "text-rose-600"
                                  }`}
                                >
                                  对账{r.billVerdict}({r.billDriftPct}%)
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        {/* Col 3: FX Rate, Min Topup, Onboarding & Test Key */}
                        <td className="tabular-nums">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-slate-800 dark:text-slate-100">
                              {r.walletRate != null ? `¥${r.walletRate}=$1` : "汇率待核"}
                            </span>
                            <span className="rounded bg-slate-100 px-1 py-[1px] text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                              {r.rateGrade}
                            </span>
                            <span className="text-[11px] text-slate-600 dark:text-slate-300">
                              起充{r.minTopupCny != null ? `¥${r.minTopupCny}` : "待核"}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                            <span className="max-w-[110px] truncate" title={r.payMethods}>
                              {r.payMethods}
                            </span>
                            <span>·</span>
                            <span className={r.testKeyReady ? "font-medium text-emerald-700 dark:text-emerald-300" : ""}>
                              {r.testKeyReady ? `✅Key(${r.testKeyGroup || "default"})` : `门${r.onboardingGate || "EMAIL"}`}
                            </span>
                            {r.shotsCaptured > 0 && <span>· {r.shotsCaptured}/4图</span>}
                          </div>
                        </td>

                        {/* Col 4: Capacity + Live 24h + Uptime/Trust (compressed from 7 rows to 2 crisp rows) */}
                        <td className="min-w-[235px] tabular-nums">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {capScore != null && (
                              <span
                                className={`inline-flex items-center rounded px-1.5 py-[1px] text-[10.5px] font-bold ${
                                  capScore >= 80
                                    ? "bg-emerald-600 text-white"
                                    : capScore >= 65
                                      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-200"
                                      : "bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300"
                                }`}
                                title={`承压 ${capScore} 分 · ${r.publicTelemetry?.capacityLabel ?? ""}`}
                              >
                                {capScore}分·{r.publicTelemetry?.capacityLabel?.replace(/\s*\([^)]+\)/, "")}
                              </span>
                            )}
                            {dailyAvg != null && (
                              <span
                                className={`text-[11px] font-semibold ${
                                  dailyAvg >= 10e9 ? "text-emerald-700 dark:text-emerald-300" : "text-rose-600 dark:text-rose-400"
                                }`}
                                title={`周总吞吐 ${formatTokenVol(r.publicTelemetry?.weekTokens)}`}
                              >
                                {dailyAvg >= 10e9 ? `日${formatTokenVol(dailyAvg)}` : `⚠️${formatTokenVol(dailyAvg)}小盘`}
                              </span>
                            )}
                            {mPerf ? (
                              <span
                                className={`inline-flex items-center gap-1 rounded px-1.5 py-[1px] text-[10.5px] font-semibold ${
                                  mPerf.sr >= 90
                                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                    : mPerf.sr >= 65
                                      ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                                      : mPerf.sr >= 30
                                        ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                                        : "bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300"
                                }`}
                              >
                                24h {mPerf.sr}%
                                {mPerf.reqs ? `·${formatReqVol(mPerf.reqs).replace("次/天", "次")}` : ""}
                                {mPerf.latMs ? `·${(mPerf.latMs / 1000).toFixed(1)}s` : ""}
                              </span>
                            ) : r.publicTelemetry?.perf24hSr != null ? (
                              <span className="text-[11px] text-slate-500">
                                全站24h {r.publicTelemetry.perf24hSr}%
                              </span>
                            ) : null}
                          </div>

                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            <span>
                              30d <b className="text-slate-700 dark:text-slate-200">{r.uptime30d != null ? `${r.uptime30d}%` : "—"}</b>
                              {r.medianMs != null ? `·${r.medianMs}ms` : ""}
                            </span>
                            {annCount != null && (
                              <span className={annCount === 0 ? "font-semibold text-rose-600 dark:text-rose-400" : ""}>
                                {annCount === 0 ? "0公告" : `公告${annCount}`}
                              </span>
                            )}
                            <span>{r.domainAgeDays != null ? `${r.domainAgeDays}天` : "域龄—"}</span>
                            {r.modelCount != null && <span>{r.modelCount}款</span>}
                            {r.hasAnthropic && <span className="text-indigo-600 dark:text-indigo-400">Claude</span>}
                            {r.hasFree && <span className="text-emerald-600 dark:text-emerald-400">免费组</span>}
                            {r.publicTelemetry?.uptimeKuma && (
                              <span className="text-teal-600 dark:text-teal-400">Uptime</span>
                            )}
                          </div>
                        </td>

                        {/* Col 5: Clean Action Hierarchy + Optional Concise Note */}
                        <td className="text-right">
                          <div className="flex flex-col items-end gap-1.5">
                            <div className="flex flex-nowrap items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => appStore.openMiniBrowser(r.domain, r.domain, undefined, true)}
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white shadow-2xs hover:bg-blue-700"
                                title="直接在比价网内打开迷你小窗（配合伴侣插件免跳出查看）"
                              >
                                <Grid2x2 className="h-3 w-3" />
                                站内开窗
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const isPicked = checkedDomains.includes(r.domain);
                                  if (isPicked) {
                                    setCheckedDomains((prev) => prev.filter((d) => d !== r.domain));
                                  } else {
                                    setCheckedDomains((prev) => [...prev, r.domain].slice(0, 6));
                                  }
                                }}
                                className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                                  checkedDomains.includes(r.domain)
                                    ? "border-teal-600 bg-teal-600 text-white shadow-2xs"
                                    : "border-teal-200 bg-teal-50/80 text-teal-700 hover:bg-teal-100 dark:border-teal-800 dark:bg-teal-950/60 dark:text-teal-300"
                                }`}
                                title={
                                  checkedDomains.includes(r.domain)
                                    ? "已加入多窗队列，点击移出（可点底部浮动栏一键多窗同屏）"
                                    : "加入多窗同屏对比队列（最多选 6 家，在站内 2/4 窗并排打开）"
                                }
                              >
                                {checkedDomains.includes(r.domain) ? "✓ 同屏" : "+同屏"}
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditDecision(r)}
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                              >
                                <Edit3 className="h-3 w-3" />
                                核价
                              </button>
                              {hasExtraL2 && (
                                <button
                                  type="button"
                                  onClick={() => setExpandedDomain(isExpanded ? null : r.domain)}
                                  aria-expanded={isExpanded}
                                  className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded-md border px-1.5 py-1 text-[11px] font-medium transition-colors ${
                                    isExpanded
                                      ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                                      : "border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                                  }`}
                                >
                                  详情
                                  {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                                </button>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => setInspectingRow(r)}
                                className={`inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10.5px] font-medium transition-colors ${
                                  r.loggedIn
                                    ? "border-emerald-200 bg-emerald-50/80 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                                    : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                }`}
                                title="实时登录候选站账号并查看后台价格表、充值汇率、分组、令牌与截图"
                              >
                                <Eye className="h-3 w-3" />
                                {r.loggedIn ? "已登后台" : "登录看"}
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    const res = await openProcurementLoggedInBrowser(secret, r.domain, "pricing");
                                    setToast({ kind: "ok", text: res.message || `已弹出 ${r.domain} 登录窗口` });
                                  } catch {
                                    window.open(r.loginUrl, "_blank", "noopener,noreferrer");
                                  }
                                }}
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                                title="在桌面弹出独立 Chromium 后台窗口"
                              >
                                <MonitorUp className="h-3 w-3" />
                                弹窗
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await navigator.clipboard.writeText(
                                      buildInquiryDraft(activeProject, r, simVolume || 10000),
                                    );
                                    setCopiedDom(r.domain);
                                  } catch {
                                    setCopiedDom("");
                                  }
                                }}
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                              >
                                <Copy className="h-3 w-3" />
                                {copiedDom === r.domain ? "已复制" : "询价"}
                              </button>
                            </div>

                            {shortNote && (
                              <button
                                type="button"
                                onClick={() => setExpandedDomain(isExpanded ? null : r.domain)}
                                className="max-w-[225px] truncate text-right text-[10.5px] text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300"
                                title={r.adminNote || shortNote}
                              >
                                {shortNote}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {/* L2 Inline Progressive Disclosure Row (all secondary details, zero truncation/duplication) */}
                      {isExpanded && (
                        <tr className="border-t border-slate-100 bg-slate-50/75 dark:border-slate-800 dark:bg-slate-950/55">
                          <td colSpan={6} className="px-4 py-2.5 text-[11.5px] text-slate-600 dark:text-slate-300">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0 flex-1 space-y-1.5">
                                {r.adminNote && (
                                  <div className="rounded-md border border-amber-200/70 bg-amber-50/70 px-2.5 py-1.5 text-slate-700 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-slate-200">
                                    <span className="font-semibold text-amber-800 dark:text-amber-300">核价/入围记录：</span>
                                    {r.adminNote}
                                  </div>
                                )}
                                {r.verifiedNote && r.verifiedNote !== r.adminNote && (
                                  <div className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
                                    <span className="font-semibold">实证备注：</span>
                                    {r.verifiedNote}
                                  </div>
                                )}
                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
                                  {r.contact && (
                                    <span>
                                      <b>联系线索：</b>
                                      {r.contact}
                                    </span>
                                  )}
                                  {r.publicTelemetry?.modelWeekTokens != null && (
                                    <span>
                                      <b>本模型周吞吐：</b>
                                      {formatTokenVol(r.publicTelemetry.modelWeekTokens)}
                                    </span>
                                  )}
                                  {r.trafficRank != null && (
                                    <span>
                                      <b>Tranco 排名：</b>#{r.trafficRank.toLocaleString()}
                                    </span>
                                  )}
                                  {mPerf?.tps != null && (
                                    <span>
                                      <b>实测速率：</b>
                                      {mPerf.tps} t/s
                                    </span>
                                  )}
                                  {mPerf?.recentBars && mPerf.recentBars.length > 0 && (
                                    <span className="inline-flex items-center gap-1">
                                      <b>近期时段：</b>
                                      <span className="inline-flex items-center gap-0.5">
                                        {mPerf.recentBars.map((v, idx) => (
                                          <span
                                            key={idx}
                                            className={`inline-block h-2.5 w-1.5 rounded-[1px] ${
                                              v >= 90 ? "bg-emerald-500" : v >= 50 ? "bg-amber-400" : "bg-rose-500"
                                            }`}
                                            title={`${v}%`}
                                          />
                                        ))}
                                      </span>
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                {filteredRows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      当前筛选条件下暂无候选供应商，可调整筛选或点击右上角「录入供应商」。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {filteredRows.length > pageSize && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span>
                共 <b>{filteredRows.length.toLocaleString()}</b> 家 · 第 {page + 1} / {Math.ceil(filteredRows.length / pageSize)} 页
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page === 0}
                  onClick={() => setPage(0)}
                  className="rounded-lg border px-2.5 py-1.5 disabled:opacity-40"
                >
                  首页
                </button>
                <button
                  type="button"
                  disabled={page === 0}
                  onClick={() => setPage((p) => p - 1)}
                  className="rounded-lg border px-3 py-1.5 disabled:opacity-40"
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={(page + 1) * pageSize >= filteredRows.length}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded-lg border px-3 py-1.5 disabled:opacity-40"
                >
                  下一页
                </button>
                <button
                  type="button"
                  disabled={(page + 1) * pageSize >= filteredRows.length}
                  onClick={() => setPage(Math.max(0, Math.ceil(filteredRows.length / pageSize) - 1))}
                  className="rounded-lg border px-2.5 py-1.5 disabled:opacity-40"
                >
                  末页
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Floating Multi-Window Procurement Dock (mirrors MarketPage bottom compare dock) */}
      {checkedDomains.length > 0 && activeProject && (
        <div
          role="region"
          aria-label="采购多窗同屏控制栏"
          className="fixed bottom-4 left-1/2 z-40 flex max-w-[96vw] -translate-x-1/2 flex-wrap lg:flex-nowrap items-center gap-1.5 whitespace-nowrap rounded-2xl border border-teal-300/90 bg-white/95 px-3 py-1.5 text-xs shadow-xl backdrop-blur dark:border-teal-800 dark:bg-slate-900/95"
        >
          <span className="inline-flex items-center gap-1 font-bold text-slate-900 dark:text-white tnum">
            <Grid2x2 className="h-3.5 w-3.5 text-teal-600" />
            已选 {Math.min(6, checkedDomains.length)}/6 家
          </span>
          <div className="hidden md:flex items-center gap-1">
            {checkedDomains.slice(0, 4).map((dom) => (
              <span
                key={dom}
                className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <span className="max-w-[110px] truncate">{dom}</span>
                <button
                  type="button"
                  aria-label={`移除 ${dom}`}
                  onClick={() => setCheckedDomains((prev) => prev.filter((d) => d !== dom))}
                  className="text-slate-400 hover:text-rose-600"
                >
                  ×
                </button>
              </span>
            ))}
            {checkedDomains.length > 4 && (
              <span className="text-[10.5px] text-slate-400">+{checkedDomains.length - 4}</span>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              const picked = checkedDomains.slice(0, 6).map((dom) => ({ domain: dom, name: dom }));
              appStore.openMultiWorkspace(picked, picked.length <= 2 ? "split2" : "grid4", true);
            }}
            className="inline-flex items-center gap-1 rounded-xl bg-teal-600 px-3 py-1.5 font-bold text-white shadow-xs hover:bg-teal-700"
          >
            <Grid2x2 className="h-3.5 w-3.5" />
            {checkedDomains.length === 1
              ? "站内开窗 + 右侧密码本"
              : `${Math.min(6, checkedDomains.length)}窗站内同屏 + 密码本`}
          </button>
          {checkedDomains.length >= 2 && (
            <button
              type="button"
              onClick={() => {
                const picked = checkedDomains.slice(0, 2).map((dom) => ({ domain: dom, name: dom }));
                appStore.openMultiWorkspace(picked, "split2", true);
              }}
              className="rounded-lg border border-teal-200 bg-teal-50/80 px-2.5 py-1 font-semibold text-teal-800 hover:bg-teal-100 dark:border-teal-800 dark:bg-teal-950/60 dark:text-teal-300"
            >
              2窗并排
            </button>
          )}
          <button
            type="button"
            disabled={batchMut.isPending}
            onClick={() => batchMut.mutate({ stage: "gate2_approved", pilotBudgetCny: 20 })}
            className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-40 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
          >
            批量试充¥20
          </button>
          <button
            type="button"
            onClick={() => setCheckedDomains([])}
            className="rounded-lg px-2 py-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            清空
          </button>
        </div>
      )}

      {/* ================= MODAL 1: SUPPLIER DECISION MAINTENANCE ================= */}
      {editingDecision && activeProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b pb-3 dark:border-slate-800">
              <h3 className="text-base font-bold">
                {editingDecision.isNewManual
                  ? `手动录入供应商 · ${activeProject.title}`
                  : `维护供应商采购状态 · ${editingDecision.domain}`}
              </h3>
              <button type="button" onClick={() => setEditingDecision(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              {editingDecision.isNewManual && (
                <label className="space-y-1 sm:col-span-2">
                  <span className="font-semibold">供应商域名 *</span>
                  <input
                    value={editingDecision.domain}
                    onChange={(e) => setEditingDecision({ ...editingDecision, domain: e.target.value })}
                    placeholder="如 api.example.com"
                    className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                  />
                </label>
              )}

              <label className="space-y-1">
                <span className="font-semibold">采购流程阶段 (SOP Stage)</span>
                <select
                  value={editingDecision.stage}
                  onChange={(e) =>
                    setEditingDecision({ ...editingDecision, stage: e.target.value as ProcurementStage })
                  }
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                >
                  {(Object.keys(STAGE_META) as ProcurementStage[]).map((st) => (
                    <option key={st} value={st}>
                      {STAGE_META[st].label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="font-semibold">计费方式</span>
                <select
                  value={editingDecision.kindOverride}
                  onChange={(e) =>
                    setEditingDecision({ ...editingDecision, kindOverride: e.target.value as "call" | "token" })
                  }
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                >
                  <option value="call">按次/按张 (call)</option>
                  <option value="token">按量 Token (token)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="font-semibold">
                  核定采购单价 (
                  {editingDecision.kindOverride === "call"
                    ? activeProject.category === "text"
                      ? "元/次"
                      : activeProject.unitLabel
                    : "输入 元/M"}
                  )
                </span>
                <input
                  type="number"
                  step="0.0001"
                  value={editingDecision.verifiedUnitCny}
                  onChange={(e) => setEditingDecision({ ...editingDecision, verifiedUnitCny: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              {editingDecision.kindOverride === "token" && (
                <label className="space-y-1">
                  <span className="font-semibold">核定输出单价 (元/M)</span>
                  <input
                    type="number"
                    step="0.0001"
                    value={editingDecision.verifiedOutputCny}
                    onChange={(e) => setEditingDecision({ ...editingDecision, verifiedOutputCny: e.target.value })}
                    className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                  />
                </label>
              )}

              <label className="space-y-1">
                <span className="font-semibold">目标分组名 (Group)</span>
                <input
                  value={editingDecision.groupOverride}
                  onChange={(e) => setEditingDecision({ ...editingDecision, groupOverride: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold">上游原始型号名</span>
                <input
                  value={editingDecision.rawModelOverride}
                  onChange={(e) => setEditingDecision({ ...editingDecision, rawModelOverride: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold">实付充值汇率 (¥ / $1 额度)</span>
                <input
                  type="number"
                  step="0.01"
                  value={editingDecision.verifiedRateCny}
                  onChange={(e) => setEditingDecision({ ...editingDecision, verifiedRateCny: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold">最低起充 (¥) & 支付方式</span>
                <div className="flex gap-2">
                  <input
                    type="number"
                    placeholder="起充¥"
                    value={editingDecision.minTopupCny}
                    onChange={(e) => setEditingDecision({ ...editingDecision, minTopupCny: e.target.value })}
                    className="w-24 rounded-lg border px-2.5 py-2 dark:border-slate-700 dark:bg-slate-800"
                  />
                  <input
                    placeholder="alipay, wechat..."
                    value={editingDecision.payMethods}
                    onChange={(e) => setEditingDecision({ ...editingDecision, payMethods: e.target.value })}
                    className="flex-1 rounded-lg border px-2.5 py-2 dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              </label>

              <label className="space-y-1">
                <span className="font-semibold">Gate 2 批准试充预算 (¥)</span>
                <input
                  type="number"
                  value={editingDecision.pilotBudgetCny}
                  onChange={(e) => setEditingDecision({ ...editingDecision, pilotBudgetCny: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold">Bill X-Ray 三单对账漂移率 (%)</span>
                <input
                  type="number"
                  step="0.1"
                  placeholder="<=15% 自动判 PASS"
                  value={editingDecision.billDriftPct}
                  onChange={(e) => setEditingDecision({ ...editingDecision, billDriftPct: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold">本站生产渠道编号 (如 #139 / #162)</span>
                <input
                  placeholder="上线后填写如 #162"
                  value={editingDecision.productionChannelId}
                  onChange={(e) => setEditingDecision({ ...editingDecision, productionChannelId: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold">商务联系方式 (QQ / 群 / TG / 微信)</span>
                <input
                  value={editingDecision.contactOverride}
                  onChange={(e) => setEditingDecision({ ...editingDecision, contactOverride: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <div className="flex flex-wrap items-center gap-4 pt-1 sm:col-span-2">
                <label className="inline-flex items-center gap-1.5 font-medium">
                  <input
                    type="checkbox"
                    checked={editingDecision.testKeyReady}
                    onChange={(e) => setEditingDecision({ ...editingDecision, testKeyReady: e.target.checked })}
                  />
                  隔离测试 Key 已就绪（禁止在此填写明文 Key）
                </label>

                <label className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
                  <input
                    type="checkbox"
                    checked={editingDecision.syncLiveRateOverride}
                    onChange={(e) =>
                      setEditingDecision({ ...editingDecision, syncLiveRateOverride: e.target.checked })
                    }
                  />
                  同步将实付汇率写入全站 L-A 实时汇率覆盖表
                </label>
              </div>

              <label className="space-y-1 sm:col-span-2">
                <span className="font-semibold">验收 / 排雷备注（严禁填入密码或 sk- 密钥）</span>
                <textarea
                  rows={3}
                  value={editingDecision.adminNote}
                  onChange={(e) => setEditingDecision({ ...editingDecision, adminNote: e.target.value })}
                  placeholder="记录登录后实测结论、分辨率/流式表现、下架或隐藏表达式排雷原因..."
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3 dark:border-slate-800">
              {!editingDecision.isNewManual ? (
                <button
                  type="button"
                  onClick={() => resetDecisionMut.mutate(editingDecision.domain)}
                  disabled={resetDecisionMut.isPending}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-xs text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  恢复 SOP 原始基线
                </button>
              ) : (
                <div />
              )}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setEditingDecision(null)}
                  className="rounded-lg border px-4 py-2 text-xs"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={!editingDecision.domain.trim() || decisionMut.isPending}
                  onClick={() => decisionMut.mutate(editingDecision)}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
                >
                  {decisionMut.isPending ? "保存中..." : "保存维护记录"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= MODAL 2: PROJECT CREATE / EDIT ================= */}
      {editingProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b pb-3 dark:border-slate-800">
              <h3 className="text-base font-bold">
                {editingProject.isNew ? "新建模型企业采购立项（支持全网 19,000+ 型号实时扫描）" : `维护立项参数 · ${editingProject.title}`}
              </h3>
              <button type="button" onClick={() => setEditingProject(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>

            {editingProject.isNew && (
              <div className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-xs dark:border-indigo-900 dark:bg-indigo-950/30">
                <div className="font-bold text-indigo-900 dark:text-indigo-200">
                  1. 从比价网全站型号库检索并自动填入（或直接填新型号如 gpt-6.3-astra）
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <input
                    value={modelPickQ}
                    onChange={(e) => setModelPickQ(e.target.value)}
                    placeholder="搜索 19,251 个型号，如 glm-5.4 / ds-v3.2 / deepseek / wan..."
                    className="min-w-[240px] flex-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 dark:border-indigo-800 dark:bg-slate-900"
                  />
                  <label className="inline-flex items-center gap-1.5 font-medium text-indigo-800 dark:text-indigo-200">
                    <input
                      type="checkbox"
                      checked={liveSweepNew}
                      onChange={(e) => setLiveSweepNew(e.target.checked)}
                    />
                    同时实时探扫头部大站最新报价
                  </label>
                </div>
                {modelPickHits.length > 0 && (
                  <div className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                    {modelPickHits.slice(0, 18).map((m) => (
                      <button
                        key={m.slug}
                        type="button"
                        onClick={() => {
                          const guessCat: ProcurementCategory =
                            /image|seedream|banana|flux|midjourney|mj_|z-image/i.test(m.slug)
                              ? "image"
                              : /video|seedance|veo|sora|vidu|kling|hailuo|minimax-h|suno/i.test(m.slug)
                                ? "video"
                                : "text";
                          setEditingProject({
                            ...editingProject,
                            id: m.slug,
                            modelSlug: m.slug,
                            title: `${m.displayName}（全网 ${m.stationCount} 站企业进货）`,
                            category: guessCat,
                            unitLabel: guessCat === "text" ? "元/M token" : guessCat === "image" ? "元/张" : "元/次",
                            officialCallCny: "",
                            maxCallCny: guessCat === "text" ? "5" : "2",
                            monthlyVolume: guessCat === "text" ? "150" : "10000",
                            agentiedStatus: `全网 ${m.stationCount} 站有报价 (${m.family})`,
                          });
                        }}
                        className="rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[11px] font-medium hover:bg-indigo-100 dark:border-indigo-800 dark:bg-slate-900"
                      >
                        <span className="font-mono font-bold">{m.slug}</span>{" "}
                        <span className="text-slate-500">({m.stationCount}站)</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <label className="space-y-1">
                <span className="font-semibold">立项 ID (英文标识) *</span>
                <input
                  disabled={!editingProject.isNew}
                  value={editingProject.id}
                  onChange={(e) => setEditingProject({ ...editingProject, id: e.target.value })}
                  placeholder="如 kling-v2.6 或 deepseek-v4"
                  className="w-full rounded-lg border px-3 py-2 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold">比价网快照模型 Slug *</span>
                <input
                  value={editingProject.modelSlug}
                  onChange={(e) =>
                    setEditingProject({
                      ...editingProject,
                      modelSlug: e.target.value,
                      id: editingProject.isNew && !editingProject.id ? e.target.value : editingProject.id,
                    })
                  }
                  placeholder="自动关联 market-<slug>.json"
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1 sm:col-span-2">
                <span className="font-semibold">立项标题 *</span>
                <input
                  value={editingProject.title}
                  onChange={(e) => setEditingProject({ ...editingProject, title: e.target.value })}
                  placeholder="如 Seedream 5.5 标准版主力生图采购"
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold">模型品类</span>
                <select
                  value={editingProject.category}
                  onChange={(e) => {
                    const cat = e.target.value as ProcurementCategory;
                    setEditingProject({
                      ...editingProject,
                      category: cat,
                      unitLabel: cat === "text" ? "元/M token" : cat === "image" ? "元/张" : "元/次",
                    });
                  }}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                >
                  <option value="image">顶级图片 (image)</option>
                  <option value="video">顶级视频 (video)</option>
                  <option value="text">旗舰文本 (text)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="font-semibold">计价单位说明</span>
                <input
                  value={editingProject.unitLabel}
                  onChange={(e) => setEditingProject({ ...editingProject, unitLabel: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold">官方/现网基准按次单价 (¥)</span>
                <input
                  type="number"
                  step="0.001"
                  value={editingProject.officialCallCny}
                  onChange={(e) => setEditingProject({ ...editingProject, officialCallCny: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold">进货最高限价上限 (¥)</span>
                <input
                  type="number"
                  step="0.001"
                  value={editingProject.maxCallCny}
                  onChange={(e) => setEditingProject({ ...editingProject, maxCallCny: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold">预计月采购量</span>
                <input
                  type="number"
                  value={editingProject.monthlyVolume}
                  onChange={(e) => setEditingProject({ ...editingProject, monthlyVolume: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold">本站零售定价说明</span>
                <input
                  value={editingProject.retailPriceNote}
                  onChange={(e) => setEditingProject({ ...editingProject, retailPriceNote: e.target.value })}
                  placeholder="如 本站售价 ¥0.15/张"
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1 sm:col-span-2">
                <span className="font-semibold">现网渠道状态 / 缺口说明</span>
                <input
                  value={editingProject.agentiedStatus}
                  onChange={(e) => setEditingProject({ ...editingProject, agentiedStatus: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <label className="space-y-1 sm:col-span-2">
                <span className="font-semibold">立项补充备注</span>
                <textarea
                  rows={2}
                  value={editingProject.notes}
                  onChange={(e) => setEditingProject({ ...editingProject, notes: e.target.value })}
                  className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
                />
              </label>
            </div>

            <div className="mt-4 flex items-center justify-between border-t pt-3 dark:border-slate-800">
              {!editingProject.isNew ? (
                <button
                  type="button"
                  onClick={() => deleteProjectMut.mutate(editingProject.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-xs text-rose-700 hover:bg-rose-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  移除立项
                </button>
              ) : (
                <div />
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setEditingProject(null)}
                  className="rounded-lg border px-4 py-2 text-xs"
                >
                  取消
                </button>
                {editingProject.isNew && (
                  <button
                    type="button"
                    disabled={
                      !editingProject.id.trim() ||
                      !editingProject.modelSlug.trim() ||
                      !editingProject.title.trim() ||
                      creatingDynamic
                    }
                    onClick={async () => {
                      setCreatingDynamic(true);
                      try {
                        const res = await createDynamicModelProcurement(secret, {
                          slug: editingProject.modelSlug.trim(),
                          title: editingProject.title.trim(),
                          category: editingProject.category,
                          officialCallCny: editingProject.officialCallCny ? Number(editingProject.officialCallCny) : null,
                          maxCallCny: editingProject.maxCallCny ? Number(editingProject.maxCallCny) : null,
                          monthlyVolume: Math.max(1, Number(editingProject.monthlyVolume) || 10000),
                          liveSweep: liveSweepNew,
                        });
                        await upsertAdminProcurementProject(secret, res.projectId, {
                          modelSlug: editingProject.modelSlug.trim(),
                          title: editingProject.title.trim(),
                          category: editingProject.category,
                          unitLabel: editingProject.unitLabel.trim(),
                          officialCallCny: editingProject.officialCallCny ? Number(editingProject.officialCallCny) : null,
                          maxCallCny: editingProject.maxCallCny ? Number(editingProject.maxCallCny) : null,
                          monthlyVolume: Math.max(1, Number(editingProject.monthlyVolume) || 10000),
                          agentiedStatus:
                            editingProject.agentiedStatus.trim() ||
                            `全网 ${res.activeStationsCount} 站有报价 · SOP 入围 ${res.shortlistedCount} 站`,
                          retailPriceNote: editingProject.retailPriceNote.trim(),
                          notes: editingProject.notes.trim(),
                          runId: res.runId,
                          activeStationsCount: res.activeStationsCount,
                          seedRows: res.seedRows,
                        });
                        setToast({
                          kind: "ok",
                          text: `已扫描全网并生成「${editingProject.title}」SOP 立项（发现 ${res.activeStationsCount} 站 · 入围 ${res.shortlistedCount} 站）`,
                        });
                        setSelectedProjectId(res.projectId);
                        setEditingProject(null);
                        invalidate();
                      } catch (e: unknown) {
                        setToast({
                          kind: "err",
                          text: e instanceof Error ? e.message : "全网扫描立项失败（请确认 8791 桥接已运行）",
                        });
                      } finally {
                        setCreatingDynamic(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {creatingDynamic ? "正在全网扫描跑 SOP..." : "一键全网扫描 + 跑 SOP 立项"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={
                    !editingProject.id.trim() ||
                    !editingProject.modelSlug.trim() ||
                    !editingProject.title.trim() ||
                    projectMut.isPending
                  }
                  onClick={() => projectMut.mutate(editingProject)}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
                >
                  {projectMut.isPending ? "保存中..." : "仅保存配置"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {showAssistedQueueModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b pb-3 dark:border-slate-800">
              <h3 className="flex items-center gap-2 text-base font-bold">
                <Sparkles className="h-4 w-4 text-amber-500" />
                半自动合作开户工作台（我准备填表建 Key 存库 · 你只管点验证提交）
              </h3>
              <button type="button" onClick={() => setShowAssistedQueueModal(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4 text-xs">
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                <b>接力分工：</b>我会在同一浏览器窗口依次打开所选站点的注册页并填好「用户名 + 邮箱别名 + 强密码」；你只需<b>勾一下 Turnstile / 填下邮箱验证码并点注册</b>（若已有账号点浮窗「改用登录页」）。只要登录成功，我立刻自动抓取 Cookie、创建探测 Key 并切到下一家！
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ["project", "当前项目未登录"],
                      ["turnstile", "全库 Turnstile 待点站 (50)"],
                      ["email", "全库仅邮箱验证站 (128)"],
                    ] as const
                  ).map(([scopeKey, label]) => (
                    <button
                      key={scopeKey}
                      type="button"
                      onClick={async () => {
                        setAssistedScope(scopeKey);
                        setAssistedLoading(true);
                        try {
                          const projUnlogged = (data?.rows ?? []).filter((r) => !r.loggedIn).slice(0, 40).map((r) => r.domain);
                          const res = await fetchAssistedOnboardingQueue(secret, {
                            domains: scopeKey === "project" && projUnlogged.length > 0 ? projUnlogged : undefined,
                            email: assistedEmail,
                          });
                          const filtered = res.items.filter((it) => {
                            if (scopeKey === "turnstile") return it.category.startsWith("TURNSTILE");
                            if (scopeKey === "email") return it.category === "EMAIL_ONLY";
                            return !it.loggedIn;
                          });
                          setAssistedItems(filtered);
                          const sel: Record<string, boolean> = {};
                          filtered.slice(0, 12).forEach((it) => {
                            sel[it.domain] = true;
                          });
                          setAssistedSelected(sel);
                          setAssistedStatus(res.queueState);
                        } finally {
                          setAssistedLoading(false);
                        }
                      }}
                      className={`rounded-lg px-2.5 py-1.5 font-semibold ${
                        assistedScope === scopeKey
                          ? "bg-amber-500 text-white"
                          : "border border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <label className="flex items-center gap-2">
                  <span>接收别名邮箱：</span>
                  <input
                    value={assistedEmail}
                    onChange={(e) => setAssistedEmail(e.target.value)}
                    className="w-48 rounded-lg border px-2.5 py-1 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-800"
                  />
                </label>
              </div>

              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={assistedOpenGmail}
                  onChange={(e) => setAssistedOpenGmail(e.target.checked)}
                />
                <span>同窗口左侧顺便打开 Gmail 收件箱标签页（方便需邮箱验证的站点直接复制验证码）</span>
              </label>

              {assistedStatus?.running && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 dark:border-indigo-800 dark:bg-indigo-950/40">
                  <div className="flex items-center justify-between font-semibold text-indigo-800 dark:text-indigo-200">
                    <span>
                      队列进行中：第 {(assistedStatus.activeIndex ?? 0) + 1} / {assistedStatus.total ?? 0} 站 ·{" "}
                      <span className="font-mono">{assistedStatus.currentDomain || "-"}</span>
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await fetchAssistedOnboardingQueue(secret, { email: assistedEmail });
                        setAssistedStatus(res.queueState);
                        if ((res.queueState.savedCount ?? 0) > 0) invalidate();
                      }}
                      className="rounded border border-indigo-300 px-2 py-0.5 text-[11px]"
                    >
                      刷新进度 (已入库 {assistedStatus.savedCount ?? 0})
                    </button>
                  </div>
                </div>
              )}

              <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50 dark:bg-slate-800">
                    <tr>
                      <th className="p-2">选</th>
                      <th className="p-2">站点域名</th>
                      <th className="p-2">类型</th>
                      <th className="p-2">已准备账号 / 邮箱 / 密码（自动预填）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {assistedItems.map((it) => (
                      <tr key={it.domain} className="border-t dark:border-slate-800">
                        <td className="p-2">
                          <input
                            type="checkbox"
                            checked={Boolean(assistedSelected[it.domain])}
                            onChange={(e) =>
                              setAssistedSelected({ ...assistedSelected, [it.domain]: e.target.checked })
                            }
                          />
                        </td>
                        <td className="p-2 font-mono font-semibold">{it.domain}</td>
                        <td className="p-2">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">
                            {it.category === "TURNSTILE_ONLY"
                              ? "人机验证"
                              : it.category === "TURNSTILE_PLUS_EMAIL"
                                ? "人机+邮箱"
                                : it.category === "EMAIL_ONLY"
                                  ? "邮箱验证"
                                  : it.category}
                          </span>
                        </td>
                        <td className="p-2 font-mono text-[10.5px] text-slate-600 dark:text-slate-300">
                          {it.prepared.username} · {it.prepared.email} · {it.prepared.password}
                        </td>
                      </tr>
                    ))}
                    {!assistedLoading && assistedItems.length === 0 && (
                      <tr>
                        <td colSpan={4} className="p-6 text-center text-slate-400">
                          当前筛选下暂无未登录站点
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between border-t pt-3 dark:border-slate-800">
                <span className="text-slate-500">
                  已选中 <b>{Object.values(assistedSelected).filter(Boolean).length}</b> 家站（单轮最多 50 家）
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAssistedQueueModal(false)}
                    className="rounded-lg border px-4 py-2"
                  >
                    关闭
                  </button>
                  <button
                    type="button"
                    disabled={assistedLoading || Object.values(assistedSelected).filter(Boolean).length === 0}
                    onClick={async () => {
                      const picked = assistedItems.filter((it) => assistedSelected[it.domain]).map((it) => it.domain);
                      try {
                        const res = await startAssistedOnboardingQueue(secret, {
                          domains: picked,
                          customEmail: assistedEmail.trim() || undefined,
                          openGmail: assistedOpenGmail,
                        });
                        setAssistedStatus(res.queueState);
                        setToast({ kind: "ok", text: res.message });
                      } catch (e: unknown) {
                        setToast({
                          kind: "err",
                          text: e instanceof Error ? e.message : "启动半自动队列失败",
                        });
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 font-semibold text-white hover:bg-amber-600 disabled:opacity-40"
                  >
                    <MonitorUp className="h-3.5 w-3.5" />
                    启动半自动合作开户窗口
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      {showImportAccountsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b pb-3 dark:border-slate-800">
              <h3 className="flex items-center gap-2 text-base font-bold">
                <KeyRound className="h-4 w-4 text-emerald-600" />
                批量导入 / 自动试登已有供应商账号
              </h3>
              <button type="button" onClick={() => setShowImportAccountsModal(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4 text-xs">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
                如果你在各个独立中转站<b>已经注册好账号</b>，在这里贴一次或填常用账密，后台会自动并行登录、拉取并创建测试令牌、同步标注为「已登录 ✓」（不会触碰任何 Turnstile 验证码）。
              </div>

              <label className="block space-y-1">
                <span className="font-semibold">方式一：按行贴入「域名 用户名/邮箱 密码」（支持空格、逗号或制表符分隔）</span>
                <textarea
                  rows={5}
                  value={importLinesText}
                  onChange={(e) => setImportLinesText(e.target.value)}
                  placeholder={"example1.com myuser1 mypass123\nexample2.top ops@example.com mypass456"}
                  className="w-full rounded-lg border px-3 py-2 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-800"
                />
              </label>

              <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700 sm:grid-cols-2">
                <div className="font-semibold sm:col-span-2">
                  方式二：常用账号批量试登（自动在当前项目未登录候选中尝试你常用的那套账号/密码）
                </div>
                <label className="space-y-1">
                  <span>常用用户名 / 邮箱</span>
                  <input
                    value={commonAccUser}
                    onChange={(e) => setCommonAccUser(e.target.value)}
                    placeholder="如 ops@example.com 或常用用户名"
                    className="w-full rounded-lg border px-3 py-1.5 dark:border-slate-700 dark:bg-slate-800"
                  />
                </label>
                <label className="space-y-1">
                  <span>常用密码</span>
                  <input
                    type="password"
                    value={commonAccPass}
                    onChange={(e) => setCommonAccPass(e.target.value)}
                    placeholder="常用测试密码"
                    className="w-full rounded-lg border px-3 py-1.5 dark:border-slate-700 dark:bg-slate-800"
                  />
                </label>
              </div>

              {importAccResults && (
                <div className="max-h-48 space-y-1 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/50">
                  {importAccResults.map((item) => (
                    <div key={item.domain} className="flex items-center justify-between text-[11px]">
                      <span className="font-mono font-semibold">{item.domain}</span>
                      <span
                        className={
                          item.status === "logged_in"
                            ? "font-semibold text-emerald-600"
                            : item.status === "captcha_required"
                              ? "text-amber-600"
                              : "text-slate-500"
                        }
                      >
                        {item.status === "logged_in"
                          ? `✓ 已登录入库 (${item.detail || ""})`
                          : item.status === "captcha_required"
                            ? "⚠ 登录接口需 Turnstile 验证（请点该行开窗登录）"
                            : `${item.status}${item.detail ? ` (${item.detail})` : ""}`}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex justify-end gap-2 border-t pt-3 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowImportAccountsModal(false)}
                  className="rounded-lg border px-4 py-2"
                >
                  关闭
                </button>
                <button
                  type="button"
                  disabled={importingAccs || (!importLinesText.trim() && !(commonAccUser.trim() && commonAccPass.trim()))}
                  onClick={async () => {
                    setImportingAccs(true);
                    setImportAccResults(null);
                    try {
                      const targetDomains =
                        commonAccUser.trim() && commonAccPass.trim()
                          ? (data?.rows ?? []).filter((r) => !r.loggedIn).slice(0, 60).map((r) => r.domain)
                          : undefined;
                      const res = await importExistingProcurementAccounts(secret, {
                        linesText: importLinesText.trim() || undefined,
                        commonUsername: commonAccUser.trim() || undefined,
                        commonPassword: commonAccPass.trim() || undefined,
                        targetDomains,
                      });
                      setImportAccResults(res.results);
                      setToast({
                        kind: res.loggedInCount > 0 ? "ok" : "err",
                        text: `共尝试 ${res.attempted} 家站，成功自动登录入库 ${res.loggedInCount} 家。`,
                      });
                      if (res.loggedInCount > 0) invalidate();
                    } catch (e: unknown) {
                      setToast({
                        kind: "err",
                        text: e instanceof Error ? e.message : "导入尝试失败（请确认 8791 本地桥接运行中）",
                      });
                    } finally {
                      setImportingAccs(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  {importingAccs ? "正在并行登录校验..." : "立即批量自动登录并入库"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {inspectingRow && activeProject && (
        <ProcurementLiveConsoleModal
          secret={secret}
          project={activeProject}
          candidate={inspectingRow}
          onClose={() => setInspectingRow(null)}
          onApplyVerifiedToDecision={(v) => {
            upsertAdminProcurementDecision(secret, activeProject.id, v.domain, {
              stage: v.modelMissing ? "trap_rejected" : "stage25_verified",
              kindOverride: v.kind,
              groupOverride: v.group,
              rawModelOverride: v.rawModel,
              verifiedUnitCny: v.unitCny,
              verifiedOutputCny: v.outputCny,
              verifiedRateCny: v.rateCny,
              testKeyReady: v.testKeyReady,
              testKeyGroup: v.testKeyGroup,
              adminNote: v.modelMissing
                ? `登录态实拉核实后台无该型号 (汇率 ¥${v.rateCny}=$1)`
                : `登录态实拉核实：${v.rawModel} (${v.group}) 单价 ¥${v.unitCny ?? "?"}，汇率 ¥${v.rateCny}=$1`,
            })
              .then(() => {
                setToast({
                  kind: "ok",
                  text: `已将 ${v.domain} 的登录实核数据回填至采购台`,
                });
                setInspectingRow(null);
                invalidate();
              })
              .catch((e: unknown) => {
                setToast({
                  kind: "err",
                  text: e instanceof Error ? e.message : "回填保存失败",
                });
              });
          }}
        />
      )}
    </div>
  );
}
