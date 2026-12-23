import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Grid2x2, X } from "lucide-react";
import {
  ApiError,
  batchAdminProcurementStage,
  deleteAdminProcurementDecision,
  deleteAdminProcurementProject,
  fetchAdminProcurement,
  openProcurementLoggedInBrowser,
  upsertAdminProcurementDecision,
  upsertAdminProcurementProject,
  type ProcurementCandidateRow,
  type ProcurementCategory,
  type ProcurementProjectSummary,
  type ProcurementStage,
} from "../lib/api";
import {
  DOMAIN_VERDICT_META,
  RATE_GRADE_META,
  computeDomainCounts,
  formatReasonCodes,
  getCandidateRowKey,
  getServerEvaluation,
  isTrustedRateGrade,
} from "../lib/procurementFramework";
import {
  batchEncryptAndUploadAdminVault,
  fetchAdminE2eeSummary,
  setAdminBearerToken,
  type AdminE2eeSummary,
  type E2eeSitePayload,
} from "../lib/e2eeCloudVault";
import { appStore } from "../lib/store";
import { ProcurementLiveConsoleModal } from "./ProcurementLiveConsoleModal";
import { ProcurementCandidateTable } from "./procurement/ProcurementCandidateTable";
import { ProcurementFilterBar } from "./procurement/ProcurementFilterBar";
import {
  AssistedQueueModal,
  DecisionModal,
  ImportAccountsModal,
  ProjectModal,
} from "./procurement/ProcurementModals";
import { ProcurementProjectBar } from "./procurement/ProcurementProjectBar";
import {
  STAGE_META,
  TRAFFIC_TIER_ORDER,
  buildInquiryDraft,
  downloadTextFile,
  hasDirectContact,
  type DecisionFormState,
  type ProcurementCandidateRowWithEnterprise,
  type ProcurementSortKey,
  type ProjectFormState,
  type RateFilterValue,
  type VerdictFilterValue,
} from "./procurement/ProcurementTypes";

export function AdminProcurementTab({ secret }: { secret: string }) {
  const qc = useQueryClient();
  const [e2eeSummary, setE2eeSummary] = useState<AdminE2eeSummary | null>(null);
  const [e2eeUploading, setE2eeUploading] = useState<{ done: number; total: number; written: number } | null>(null);

  useEffect(() => {
    if (!secret) return;
    setAdminBearerToken(secret);
    fetchAdminE2eeSummary(secret).then((s) => {
      if (s) setE2eeSummary(s);
    });
  }, [secret]);

  const [catFilter, setCatFilter] = useState<ProcurementCategory | "all">("all");
  const [projectSearch, setProjectSearch] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [stageFilter, setStageFilter] = useState("active");
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilterValue>("all");
  const [rateFilter, setRateFilter] = useState<RateFilterValue>("all");
  const [kindFilter, setKindFilter] = useState<"all" | "call" | "token">("all");
  const [contactOnly, setContactOnly] = useState(false);
  const [peak98Only, setPeak98Only] = useState(false);
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<ProcurementSortKey>("enterprise");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(20);
  const [volumeOverride, setVolumeOverride] = useState("");

  // Composite row identity selection & expansion (always cleared on project switch)
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [copyState, setCopyState] = useState<Record<string, "ok" | "err">>({});

  const [editingDecision, setEditingDecision] = useState<DecisionFormState | null>(null);
  const [editingProject, setEditingProject] = useState<ProjectFormState | null>(null);
  const [inspectingRow, setInspectingRow] = useState<ProcurementCandidateRow | null>(null);
  const [showImportAccountsModal, setShowImportAccountsModal] = useState(false);
  const [showAssistedQueueModal, setShowAssistedQueueModal] = useState(false);

  const { data, error, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["admin-procurement", selectedProjectId],
    queryFn: () => fetchAdminProcurement(secret, selectedProjectId || undefined),
    enabled: Boolean(secret),
    staleTime: 10_000,
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 1,
  });

  const isProjectNotFound =
    error instanceof ApiError && (error.status === 404 || error.code === "project_not_found");
  const activeProject = isProjectNotFound ? null : (data?.activeProject ?? null);

  useEffect(() => {
    if (activeProject && !selectedProjectId) {
      setSelectedProjectId(activeProject.id);
    }
  }, [activeProject, selectedProjectId]);

  // Always clear candidate selection, expanded drawer, and pagination when switching projects
  useEffect(() => {
    setSelectedKeys([]);
    setExpandedKey(null);
    setPage(0);
    if (activeProject) {
      setVolumeOverride(String(activeProject.monthlyVolume || 10000));
    }
  }, [selectedProjectId, activeProject?.id]);

  const selectProject = (projectId: string) => {
    setSelectedKeys([]);
    setExpandedKey(null);
    setPage(0);
    setSelectedProjectId(projectId);
  };

  const copyTextHonestly = async (key: string, text: string) => {
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        throw new Error("clipboard_unavailable");
      }
      await navigator.clipboard.writeText(text);
      setCopyState((prev) => ({ ...prev, [key]: "ok" }));
      window.setTimeout(() => {
        setCopyState((prev) => {
          if (prev[key] !== "ok") return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }, 1500);
    } catch {
      setCopyState((prev) => ({ ...prev, [key]: "err" }));
      window.setTimeout(() => {
        setCopyState((prev) => {
          if (prev[key] !== "err") return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }, 1800);
    }
  };

  const visibleProjects = useMemo(() => {
    const list = data?.projects ?? [];
    const byCat = catFilter === "all" ? list : list.filter((p) => p.category === catFilter);
    const pq = projectSearch.trim().toLowerCase();
    if (!pq) return byCat;
    return byCat.filter((p) =>
      [p.id, p.modelSlug, p.title, p.agentiedStatus].join(" ").toLowerCase().includes(pq),
    );
  }, [data?.projects, catFilter, projectSearch]);

  const allRows = useMemo(
    () => (isProjectNotFound ? [] : ((data?.rows ?? []) as ProcurementCandidateRowWithEnterprise[])),
    [data?.rows, isProjectNotFound],
  );

  // Single source of truth for summary strip & verdict chips
  const domainCounts = useMemo(
    () =>
      data?.summary?.domainCounts ??
      activeProject?.domainCounts ??
      computeDomainCounts(allRows),
    [data?.summary?.domainCounts, activeProject?.domainCounts, allRows],
  );

  const hasActiveFilters = Boolean(
    verdictFilter !== "all" ||
      rateFilter !== "all" ||
      kindFilter !== "all" ||
      contactOnly ||
      peak98Only ||
      search.trim() !== "" ||
      stageFilter !== "active",
  );

  const resetAllFilters = () => {
    setVerdictFilter("all");
    setRateFilter("all");
    setKindFilter("all");
    setContactOnly(false);
    setPeak98Only(false);
    setSearch("");
    setStageFilter("active");
    setPage(0);
  };

  // Single source of truth filtering & sorting (consumes getServerEvaluation(row))
  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = allRows.filter((r) => {
      const evalData = getServerEvaluation(r);

      if (verdictFilter !== "all" && evalData.verdict !== verdictFilter) return false;
      if (rateFilter === "trusted" && !isTrustedRateGrade(evalData.rateGradeCode)) return false;
      if (rateFilter !== "all" && rateFilter !== "trusted" && evalData.rateGradeCode !== rateFilter) {
        return false;
      }
      if (kindFilter !== "all" && r.kind !== kindFilter) return false;
      if (contactOnly && !hasDirectContact(r)) return false;
      if (peak98Only && (r.enterprise?.stability?.peakRate ?? -1) < 98) return false;

      if (
        q &&
        ![
          r.domain,
          r.stationName || "",
          r.group,
          r.rawModel,
          r.contact,
          r.payMethods,
          r.adminNote,
          r.productionChannelId,
          evalData.rateTrustLabel,
          ...formatReasonCodes(evalData.reasonCodes),
          ...(r.enterprise?.contacts?.wechat ?? []),
          ...(r.enterprise?.contacts?.qq ?? []),
          ...(r.enterprise?.contacts?.telegram ?? []),
        ]
          .join(" ")
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }

      switch (stageFilter) {
        case "active":
          return verdictFilter !== "all" ? true : r.stage !== "trap_rejected";
        case "sop_only":
          return r.stage !== "trap_rejected" && r.sourceBase !== "market_base";
        case "verified":
          return evalData.loggedInVerified || Boolean(r.loggedIn);
        case "big_scale": {
          if (r.stage === "trap_rejected") return false;
          const pt = r.publicTelemetry;
          const daily = pt?.dailyAvgTokens ?? 0;
          const mSr = pt?.modelPerf24h?.sr ?? 0;
          const mReqs = pt?.modelPerf24h?.reqs ?? 0;
          return (
            daily >= 10e9 ||
            (pt?.perf24hReqs ?? 0) >= 50_000 ||
            (mSr >= 65 && (mReqs >= 1000 || (r.trafficRank ?? 9_999_999) <= 100_000))
          );
        }
        case "gate2":
          return r.stage === "gate2_approved" || r.stage === "pilot_testing";
        case "online":
          return r.stage === "gate3_primary" || r.stage === "gate3_backup";
        case "rejected":
          return r.stage === "trap_rejected";
        default:
          return true;
      }
    });

    if (sortBy === "default") return list;
    return [...list].sort((a, b) => {
      if (sortBy === "enterprise") {
        const ea = getServerEvaluation(a);
        const eb = getServerEvaluation(b);
        const va = DOMAIN_VERDICT_META[ea.verdict].order;
        const vb = DOMAIN_VERDICT_META[eb.verdict].order;
        if (va !== vb) return va - vb;
        if (eb.passedCount !== ea.passedCount) return eb.passedCount - ea.passedCount;
        const ta = a.enterprise?.stress?.measuredTpm ?? -1;
        const tb = b.enterprise?.stress?.measuredTpm ?? -1;
        if (tb !== ta) return tb - ta;
        return (a.effectiveUnitCny ?? 999_999) - (b.effectiveUnitCny ?? 999_999);
      }
      if (sortBy === "tpm") {
        const tb = b.enterprise?.stress?.measuredTpm ?? -1;
        const ta = a.enterprise?.stress?.measuredTpm ?? -1;
        if (tb !== ta) return tb - ta;
        return (b.enterprise?.stress?.maxConcurrencyPassed ?? -1) - (a.enterprise?.stress?.maxConcurrencyPassed ?? -1);
      }
      if (sortBy === "traffic") {
        const tra = TRAFFIC_TIER_ORDER[a.enterprise?.traffic?.tier ?? "unknown"] ?? 4;
        const trb = TRAFFIC_TIER_ORDER[b.enterprise?.traffic?.tier ?? "unknown"] ?? 4;
        if (tra !== trb) return tra - trb;
        return (a.enterprise?.traffic?.rank ?? a.trafficRank ?? 99_999_999) - (b.enterprise?.traffic?.rank ?? b.trafficRank ?? 99_999_999);
      }
      if (sortBy === "score") {
        if (b.score !== a.score) return b.score - a.score;
        return (a.effectiveUnitCny ?? 999_999) - (b.effectiveUnitCny ?? 999_999);
      }
      if (sortBy === "capacity") {
        const primaryKind: "call" | "token" = activeProject?.category === "text" ? "token" : "call";
        const priceTier = (row: ProcurementCandidateRowWithEnterprise) => {
          if (row.discountPct != null && row.discountPct <= -200) return 3;
          if (row.kind !== primaryKind) return 2;
          const cap = row.kind === "call" ? activeProject?.maxCallCny : activeProject?.maxInputCny;
          if (cap != null && cap > 0 && row.effectiveUnitCny != null && row.effectiveUnitCny > cap) return 1;
          return 0;
        };
        const pDiff = priceTier(a) - priceTier(b);
        if (pDiff !== 0) return pDiff;
        const cDiff = (b.publicTelemetry?.capacityScore ?? -1) - (a.publicTelemetry?.capacityScore ?? -1);
        if (cDiff !== 0) return cDiff;
        return (a.effectiveUnitCny ?? 999_999) - (b.effectiveUnitCny ?? 999_999);
      }
      if (sortBy === "sr24h") {
        const sa = a.publicTelemetry?.modelPerf24h?.sr ?? a.publicTelemetry?.perf24hSr ?? -1;
        const sb = b.publicTelemetry?.modelPerf24h?.sr ?? b.publicTelemetry?.perf24hSr ?? -1;
        return sb - sa;
      }
      return (a.effectiveUnitCny ?? 999_999) - (b.effectiveUnitCny ?? 999_999);
    });
  }, [
    allRows,
    verdictFilter,
    rateFilter,
    kindFilter,
    contactOnly,
    peak98Only,
    search,
    stageFilter,
    sortBy,
    activeProject?.category,
    activeProject?.maxCallCny,
    activeProject?.maxInputCny,
  ]);

  const selectedRows = useMemo(() => {
    if (!activeProject || selectedKeys.length === 0) return [];
    const set = new Set(selectedKeys);
    return allRows.filter((r) => set.has(getCandidateRowKey(activeProject.id, r)));
  }, [activeProject, allRows, selectedKeys]);

  const selectedUniqueDomains = useMemo(
    () => Array.from(new Set(selectedRows.map((r) => r.domain))),
    [selectedRows],
  );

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
      if (res.activeProject) selectProject(res.activeProject.id);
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
      selectProject(res.activeProject?.id ?? "");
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
        syncLiveRateOverride: false,
      }),
    onSuccess: (_, f) => {
      setToast({
        kind: "ok",
        text: `已更新 ${f.domain} 推进阶段为「${STAGE_META[f.stage].label}」`,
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
      setToast({ kind: "ok", text: `已重置 ${dom} 至原始快照基线` });
      setEditingDecision(null);
      invalidate();
    },
  });

  const batchMut = useMutation({
    mutationFn: (p: { stage: ProcurementStage; pilotBudgetCny?: number }) =>
      batchAdminProcurementStage(secret, {
        projectId: activeProject!.id,
        domains: selectedUniqueDomains,
        stage: p.stage,
        pilotBudgetCny: p.pilotBudgetCny,
      }),
    onSuccess: (res) => {
      setToast({ kind: "ok", text: `已批量更新 ${res.updatedCount} 家供应商状态` });
      setSelectedKeys([]);
      invalidate();
    },
    onError: (e: unknown) => {
      setToast({ kind: "err", text: e instanceof Error ? e.message : "批量操作失败" });
    },
  });

  const simVolume = Math.max(0, Number(volumeOverride) || activeProject?.monthlyVolume || 0);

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
      return;
    }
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
  };

  const handleUploadE2ee = async (items: E2eeSitePayload[]) => {
    setE2eeUploading({ done: 0, total: items.length, written: 0 });
    const res = await batchEncryptAndUploadAdminVault(secret, items, (done, total, written) => {
      setE2eeUploading({ done, total, written });
    });
    setE2eeUploading(null);
    if (res.error === "vault_key_locked") {
      setToast({
        kind: "err",
        text: "当前浏览器会话未解锁加密密钥，请重新登录管理员账号后再试",
      });
      return;
    }
    const fresh = await fetchAdminE2eeSummary(secret);
    if (fresh) setE2eeSummary(fresh);
    setToast({
      kind: res.ok ? "ok" : "err",
      text: res.ok
        ? `已加密并同步 ${res.written.toLocaleString()} 个站点到云端加密库`
        : `已同步 ${res.written} 个站点，有 ${res.failedBatches} 个分片失败`,
    });
  };

  const exportGate2Yaml = () => {
    if (!activeProject) return;
    const targets =
      selectedRows.length > 0
        ? selectedRows
        : allRows.filter((r) => r.stage === "gate2_approved" || r.stage === "stage25_verified");
    const totalBudget = targets.reduce((acc, r) => acc + (r.pilotBudgetCny ?? 20), 0);
    const expiresAt = new Date(Date.now() + 72 * 3600_000).toISOString();
    const yStr = (v: unknown) => JSON.stringify(String(v ?? ""));
    const yaml = [
      `# Wholesale Procurement - Pilot Recharge Request (Pending Human Approval)`,
      `gate: 2`,
      `status: "pending_approval"`,
      `project_id: ${yStr(activeProject.id)}`,
      `run_id: ${yStr(activeProject.runId)}`,
      `model_slug: ${yStr(activeProject.modelSlug)}`,
      `approved: false`,
      `expires_at: ${yStr(expiresAt)}`,
      `estimated_pilot_budget_cny: ${totalBudget.toFixed(1)}`,
      `candidate_targets:`,
      ...targets.map(
        (r) =>
          `  - domain: ${yStr(r.domain)}\n    group: ${yStr(r.group)}\n    raw_model: ${yStr(r.rawModel)}\n    est_budget_cny: ${r.pilotBudgetCny ?? 20}`,
      ),
    ].join("\n");
    downloadTextFile(`pilot-plan-${activeProject.id}-pending.yaml`, yaml);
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

  // CSV export consumes the exact same ServerDomainEvaluation as filter, summary & table
  const exportBillXrayCsv = () => {
    if (!activeProject) return;
    const targets = selectedRows.length > 0 ? selectedRows : filteredRows.slice(0, 50);
    const header =
      "站点,推进阶段,服务端交付结论,通过维度,风控否决,汇率核验,目标分组,上游型号,核定单价,实付充值(元),三单漂移率(%),本站渠道号,判定依据,备注";
    const esc = (v: string | number | null | undefined) => {
      if (v == null || v === "") return "";
      if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
      let s = String(v).replace(/[\r\n]+/g, " ");
      if (/^[=+\-@\t]/.test(s)) s = `'${s}`;
      return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = targets.map((r) => {
      const ev = getServerEvaluation(r);
      return [
        r.domain,
        STAGE_META[r.stage].label,
        DOMAIN_VERDICT_META[ev.verdict].label,
        `${ev.passedCount}/${ev.totalDims}`,
        ev.vetoApplied ? "是" : "否",
        ev.rateTrustLabel || RATE_GRADE_META[ev.rateGradeCode].label,
        r.group,
        r.rawModel,
        r.effectiveUnitCny ?? "",
        r.pilotBudgetCny ?? "",
        r.billDriftPct ?? "",
        r.productionChannelId,
        formatReasonCodes(ev.reasonCodes).join(" / "),
        r.adminNote || "",
      ]
        .map(esc)
        .join(",");
    });
    downloadTextFile(`${activeProject.id}-核验对账表.csv`, [header, ...lines].join("\r\n"));
  };

  return (
    <div className="space-y-3">
      {toast && (
        <div
          className={`flex items-center justify-between border-l-2 px-3 py-2 text-xs font-medium ${
            toast.kind === "ok"
              ? "border-emerald-500 bg-emerald-50/70 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
              : "border-rose-500 bg-rose-50/70 text-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
          }`}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Graceful 404 project_not_found handling — NEVER silently display the wrong project */}
      {isProjectNotFound && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border-y border-amber-300 bg-amber-50/70 px-4 py-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <span className="inline-flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            未找到该项目，可能已被删除或链接失效
          </span>
          <button
            type="button"
            onClick={() => selectProject("")}
            className="rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700"
          >
            返回立项列表
          </button>
        </div>
      )}

      {error && !isProjectNotFound && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-y border-rose-200 bg-rose-50/60 px-4 py-2.5 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200"
        >
          <span>采购工作台加载失败：{error instanceof Error ? error.message : "请稍后重试"}</span>
          <button
            type="button"
            onClick={() => void refetch()}
            className="font-semibold text-rose-700 underline dark:text-rose-300"
          >
            重试
          </button>
        </div>
      )}

      <ProcurementProjectBar
        projects={data?.projects ?? []}
        visibleProjects={visibleProjects}
        activeProject={activeProject}
        catFilter={catFilter}
        onCatFilterChange={setCatFilter}
        projectSearch={projectSearch}
        onProjectSearchChange={setProjectSearch}
        onSelectProject={selectProject}
        onCreateProject={() => openProjectEditor(null)}
        onEditProject={(proj) => openProjectEditor(proj)}
        onOpenAssistedQueue={() => setShowAssistedQueueModal(true)}
        onOpenImportAccounts={() => setShowImportAccountsModal(true)}
        onUploadE2eeFile={handleUploadE2ee}
        onUploadError={(msg) => setToast({ kind: "err", text: msg })}
        e2eeSummary={e2eeSummary}
        e2eeUploading={e2eeUploading}
        isLoading={isLoading}
        isFetching={isFetching}
        onRefresh={() => void refetch()}
        volumeOverride={volumeOverride}
        onVolumeOverrideChange={setVolumeOverride}
        domainCounts={domainCounts}
        verdictFilter={verdictFilter}
        onVerdictFilterChange={(v) => {
          setVerdictFilter(v);
          setPage(0);
        }}
      />

      {activeProject && (
        <div className="space-y-3">
          <ProcurementFilterBar
            activeProject={activeProject}
            allRows={allRows}
            filteredRows={filteredRows}
            stageFilter={stageFilter}
            onStageFilterChange={(s) => {
              setStageFilter(s);
              setPage(0);
            }}
            rateFilter={rateFilter}
            onRateFilterChange={(rf) => {
              setRateFilter(rf);
              setPage(0);
            }}
            kindFilter={kindFilter}
            onKindFilterChange={(k) => {
              setKindFilter(k);
              setPage(0);
            }}
            contactOnly={contactOnly}
            onContactOnlyChange={(v) => {
              setContactOnly(v);
              setPage(0);
            }}
            peak98Only={peak98Only}
            onPeak98OnlyChange={(v) => {
              setPeak98Only(v);
              setPage(0);
            }}
            search={search}
            onSearchChange={(q) => {
              setSearch(q);
              setPage(0);
            }}
            sortBy={sortBy}
            onSortByChange={(s) => {
              setSortBy(s);
              setPage(0);
            }}
            pageSize={pageSize}
            onPageSizeChange={(sz) => {
              setPageSize(sz);
              setPage(0);
            }}
            hasActiveFilters={hasActiveFilters}
            onResetFilters={resetAllFilters}
            selectedCount={selectedKeys.length}
            batchPending={batchMut.isPending}
            onOpenMultiWorkspace={() => {
              const picked =
                selectedUniqueDomains.length > 0
                  ? selectedUniqueDomains.slice(0, 6).map((dom) => ({ domain: dom, name: dom }))
                  : filteredRows
                      .filter((x) => x.stage !== "trap_rejected")
                      .slice(0, 4)
                      .map((x) => ({ domain: x.domain, name: x.domain }));
              if (picked.length > 0) {
                appStore.openMultiWorkspace(picked, picked.length <= 2 ? "split2" : "grid4", true);
              }
            }}
            onNewManualDecision={openNewManualDecision}
            onBatchPilot={() => batchMut.mutate({ stage: "gate2_approved", pilotBudgetCny: 20 })}
            onBatchReject={() => batchMut.mutate({ stage: "trap_rejected" })}
            onExportGate2Yaml={exportGate2Yaml}
            onExportInquiries={exportBatchInquiries}
            onExportCsv={exportBillXrayCsv}
          />

          <ProcurementCandidateTable
            project={activeProject}
            rows={filteredRows}
            page={page}
            pageSize={pageSize}
            onPageChange={setPage}
            selectedKeys={selectedKeys}
            onToggleSelectKey={(key) =>
              setSelectedKeys((prev) =>
                prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
              )
            }
            onToggleSelectPage={(pageKeys, checked) =>
              setSelectedKeys((prev) =>
                checked
                  ? Array.from(new Set([...prev, ...pageKeys]))
                  : prev.filter((k) => !pageKeys.includes(k)),
              )
            }
            expandedKey={expandedKey}
            onToggleExpandKey={(key) => setExpandedKey((prev) => (prev === key ? null : key))}
            copyState={copyState}
            onCopy={copyTextHonestly}
            simVolume={simVolume}
            onOpenMiniBrowser={(domain) => appStore.openMiniBrowser(domain, domain, undefined, true)}
            onEditDecision={openEditDecision}
            onInspectRow={setInspectingRow}
            onOpenLoggedInBrowser={async (r) => {
              try {
                const res = await openProcurementLoggedInBrowser(secret, r.domain, "pricing");
                setToast({ kind: "ok", text: res.message || `已弹出 ${r.domain} 登录窗口` });
              } catch {
                window.open(r.loginUrl, "_blank", "noopener,noreferrer");
              }
            }}
          />
        </div>
      )}

      {/* Floating Multi-Window Dock */}
      {selectedUniqueDomains.length > 0 && activeProject && (
        <div
          role="region"
          aria-label="采购多窗同屏控制栏"
          className="fixed bottom-4 left-1/2 z-40 flex max-w-[96vw] -translate-x-1/2 flex-wrap items-center gap-1.5 whitespace-nowrap rounded-xl border border-teal-300 bg-white/95 px-3 py-1.5 text-xs shadow-lg backdrop-blur dark:border-teal-800 dark:bg-slate-900/95"
        >
          <span className="inline-flex items-center gap-1 font-bold text-slate-900 dark:text-white tnum">
            <Grid2x2 className="h-3.5 w-3.5 text-teal-600" />
            已选 {selectedUniqueDomains.length} 家
          </span>
          <button
            type="button"
            onClick={() => {
              const picked = selectedUniqueDomains.slice(0, 6).map((dom) => ({ domain: dom, name: dom }));
              appStore.openMultiWorkspace(picked, picked.length <= 2 ? "split2" : "grid4", true);
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-3 py-1 font-semibold text-white hover:bg-teal-700"
          >
            <Grid2x2 className="h-3.5 w-3.5" />
            {selectedUniqueDomains.length === 1
              ? "站内开窗 + 密码本"
              : `${Math.min(6, selectedUniqueDomains.length)}窗同屏 + 密码本`}
          </button>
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
            onClick={() => setSelectedKeys([])}
            className="rounded-lg px-2 py-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
          >
            清空
          </button>
        </div>
      )}

      {editingDecision && activeProject && (
        <DecisionModal
          project={activeProject}
          form={editingDecision}
          onChange={setEditingDecision}
          onClose={() => setEditingDecision(null)}
          onSave={() => decisionMut.mutate(editingDecision)}
          onReset={() => resetDecisionMut.mutate(editingDecision.domain)}
          saving={decisionMut.isPending}
          resetting={resetDecisionMut.isPending}
        />
      )}

      {editingProject && (
        <ProjectModal
          secret={secret}
          form={editingProject}
          onChange={setEditingProject}
          onClose={() => setEditingProject(null)}
          onSave={() => projectMut.mutate(editingProject)}
          onDelete={() => deleteProjectMut.mutate(editingProject.id)}
          onDynamicCreated={(pid, msg) => {
            setToast({ kind: "ok", text: msg });
            selectProject(pid);
            setEditingProject(null);
            invalidate();
          }}
          onError={(msg) => setToast({ kind: "err", text: msg })}
          saving={projectMut.isPending}
        />
      )}

      {showAssistedQueueModal && (
        <AssistedQueueModal
          secret={secret}
          rows={allRows}
          onClose={() => setShowAssistedQueueModal(false)}
          onToast={(kind, text) => setToast({ kind, text })}
          onInvalidate={invalidate}
        />
      )}

      {showImportAccountsModal && (
        <ImportAccountsModal
          secret={secret}
          rows={allRows}
          onClose={() => setShowImportAccountsModal(false)}
          onToast={(kind, text) => setToast({ kind, text })}
          onInvalidate={invalidate}
        />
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
                setToast({ kind: "ok", text: `已将 ${v.domain} 的登录实核数据回填至采购台` });
                setInspectingRow(null);
                invalidate();
              })
              .catch((e: unknown) => {
                setToast({ kind: "err", text: e instanceof Error ? e.message : "回填保存失败" });
              });
          }}
        />
      )}
    </div>
  );
}
