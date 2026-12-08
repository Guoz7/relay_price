import { useEffect, useMemo, useState, type FormEvent } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Edit3,
  Eye,
  EyeOff,
  ExternalLink,
  GitFork,
  Link2,
  Lock,
  LogOut,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Unlink,
  X,
} from "lucide-react";
import { fmtMoney, formatRelativeTime } from "@relay/shared";
import {
  deleteAdminStationOverride,
  fetchAdminAnomalies,
  fetchAdminClusters,
  fetchAdminOverview,
  fetchAdminStations,
  patchAdminQuoteAnomaly,
  patchAdminStation,
  type AdminAnomalyRow,
  type AdminClusterGroup,
  type AdminStationRow,
} from "../lib/api";

const SESSION_SECRET_KEY = "rp_admin_secret";

type AdminTab = "stations" | "clusters" | "anomalies";
type StationTier = "all" | "priced" | "gateway" | "closed" | "flagged" | "overridden" | "unbound";

const STATION_TIERS: Array<{ id: StationTier; label: string }> = [
  { id: "all", label: "全部" },
  { id: "priced", label: "公开比价" },
  { id: "gateway", label: "存活网关" },
  { id: "closed", label: "停服隐藏" },
  { id: "flagged", label: "风险隔离" },
  { id: "overridden", label: "有人工覆写" },
  { id: "unbound", label: "已解绑镜像" },
];

const FLAG_PRESETS: Array<{ code: string; label: string }> = [
  { code: "downgraded", label: "实测降智 / 替换模型" },
  { code: "spoofed", label: "模型造假" },
  { code: "billing_drift", label: "扣费异常 / 暗扣" },
  { code: "offline", label: "连续失联" },
  { code: "runaway", label: "跑路 / 诈骗风险" },
  { code: "unstable", label: "频繁掉线 / 不稳定" },
  { code: "suspect", label: "疑似掺假 / 异常" },
];

const VERIF_LEVELS = [
  { value: "L0", label: "L0 · 未人工实测" },
  { value: "L2+", label: "L2+ · 真实对话实测通过" },
  { value: "L2!", label: "L2! · 实测发现异常预警" },
  { value: "L4+", label: "L4+ · 深度压测与缓存认证" },
];

function readSessionSecret(): string {
  try {
    return (window.sessionStorage.getItem(SESSION_SECRET_KEY) || "").trim();
  } catch {
    return "";
  }
}

function writeSessionSecret(val: string) {
  try {
    if (val.trim()) {
      window.sessionStorage.setItem(SESSION_SECRET_KEY, val.trim());
    } else {
      window.sessionStorage.removeItem(SESSION_SECRET_KEY);
    }
  } catch {
    // ignore storage errors in restricted contexts
  }
}

function classifyAuthError(err: unknown): { kind: "not_configured" | "unauthorized" | "other"; message: string } {
  const msg = err instanceof Error ? err.message : String(err || "请求失败");
  if (/admin_secret_not_configured|503/i.test(msg)) {
    return { kind: "not_configured", message: msg };
  }
  if (/unauthorized|invalid_secret|forbidden|401|403/i.test(msg)) {
    return { kind: "unauthorized", message: msg };
  }
  return { kind: "other", message: msg };
}

function hasGovernanceOverride(r: AdminStationRow): boolean {
  return Boolean(
    r.gov_updated_at != null ||
      r.override_status != null ||
      r.override_flagged != null ||
      r.override_flag_reason != null ||
      r.override_topup_price != null ||
      r.override_verif_level != null ||
      r.brand_cluster != null ||
      (r.admin_note && r.admin_note.trim()),
  );
}

function formatStatusBadge(status: string) {
  if (status === "active") {
    return {
      label: "上架 (active)",
      cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
    };
  }
  if (status === "gateway") {
    return {
      label: "存活网关 (gateway)",
      cls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
    };
  }
  if (status === "hidden") {
    return {
      label: "隐藏 (hidden)",
      cls: "bg-amber-50 text-amber-700 ring-1 ring-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
    };
  }
  return {
    label: `停服 (${status || "closed"})`,
    cls: "bg-slate-100 text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
  };
}

function escapeCsvCell(val: unknown): string {
  if (val == null) return "";
  const s = String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function anomalyKey(r: { station_domain: string; model_slug: string; group_name: string; lane: string }): string {
  return `${r.station_domain}::${r.model_slug}::${r.group_name}::${r.lane}`;
}

export function AdminDataPage() {
  const queryClient = useQueryClient();

  // Auth Gate State (sessionStorage only)
  const [secret, setSecret] = useState<string>(readSessionSecret);
  const [secretInput, setSecretInput] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [gateError, setGateError] = useState<{
    kind: "not_configured" | "unauthorized" | "other";
    message: string;
  } | null>(null);

  // Toast Feedback
  const [toast, setToast] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(t);
  }, [toast]);

  const notify = (tone: "ok" | "err", text: string) => setToast({ tone, text });

  // Active Tab
  const [activeTab, setActiveTab] = useState<AdminTab>("stations");

  // Tab 1: Stations Filter & Pagination
  const [tier, setTier] = useState<StationTier>("all");
  const [stationQInput, setStationQInput] = useState("");
  const [stationQ, setStationQ] = useState("");
  const [stationPage, setStationPage] = useState(1);

  useEffect(() => {
    const t = window.setTimeout(() => {
      const next = stationQInput.trim();
      setStationQ((prev) => {
        if (prev !== next) setStationPage(1);
        return next;
      });
    }, 200);
    return () => window.clearTimeout(t);
  }, [stationQInput]);

  // Station Drawer Editor State
  const [editingRow, setEditingRow] = useState<AdminStationRow | null>(null);
  const [editStatus, setEditStatus] = useState<string>("active");
  const [editFlagged, setEditFlagged] = useState<boolean>(false);
  const [editFlagReason, setEditFlagReason] = useState<string>("");
  const [editTopup, setEditTopup] = useState<string>("");
  const [editVerifLevel, setEditVerifLevel] = useState<string>("L0");
  const [editClusterMode, setEditClusterMode] = useState<"auto" | "unbound" | "custom">("auto");
  const [editCustomCluster, setEditCustomCluster] = useState<string>("");
  const [editAdminNote, setEditAdminNote] = useState<string>("");

  const openEditor = (row: AdminStationRow) => {
    setEditingRow(row);
    setEditStatus(row.override_status || row.status || "active");
    const flagged = row.override_flagged != null ? row.override_flagged === 1 : row.is_flagged === 1;
    setEditFlagged(flagged);
    setEditFlagReason(row.override_flag_reason ?? row.flag_reason ?? "");
    const tp = row.override_topup_price ?? row.topup_price;
    setEditTopup(tp != null ? String(tp) : "");
    setEditVerifLevel(row.override_verif_level || row.verif_level || "L0");
    if (row.brand_cluster === "__UNBOUND__") {
      setEditClusterMode("unbound");
      setEditCustomCluster("");
    } else if (row.brand_cluster && row.brand_cluster.trim()) {
      setEditClusterMode("custom");
      setEditCustomCluster(row.brand_cluster.trim());
    } else {
      setEditClusterMode("auto");
      setEditCustomCluster("");
    }
    setEditAdminNote(row.admin_note ?? "");
  };

  // Tab 2: Clusters State
  const [clusterQInput, setClusterQInput] = useState("");
  const [clusterQ, setClusterQ] = useState("");
  const [mergingDomain, setMergingDomain] = useState<string | null>(null);
  const [mergeTargetBrand, setMergeTargetBrand] = useState("");

  useEffect(() => {
    const t = window.setTimeout(() => setClusterQ(clusterQInput.trim()), 200);
    return () => window.clearTimeout(t);
  }, [clusterQInput]);

  // Tab 3: Anomalies State
  const [anomalyQInput, setAnomalyQInput] = useState("");
  const [anomalyQ, setAnomalyQ] = useState("");
  const [anomalyPage, setAnomalyPage] = useState(1);
  // Keep session-reviewed rows so operators can re-isolate with one click even after query refresh
  const [recentlyReviewed, setRecentlyReviewed] = useState<Record<string, AdminAnomalyRow>>({});

  useEffect(() => {
    const t = window.setTimeout(() => {
      const next = anomalyQInput.trim();
      setAnomalyQ((prev) => {
        if (prev !== next) setAnomalyPage(1);
        return next;
      });
    }, 200);
    return () => window.clearTimeout(t);
  }, [anomalyQInput]);

  // Overview Query (also validates restored sessionStorage secret)
  const overviewQ = useQuery({
    queryKey: ["admin-overview", secret],
    queryFn: () => fetchAdminOverview(secret),
    enabled: Boolean(secret),
    retry: false,
  });

  useEffect(() => {
    if (overviewQ.isError && secret) {
      const classified = classifyAuthError(overviewQ.error);
      setGateError(classified);
      if (classified.kind === "unauthorized" || classified.kind === "not_configured") {
        writeSessionSecret("");
        setSecret("");
      }
    }
  }, [overviewQ.isError, overviewQ.error, secret]);

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    const candidate = secretInput.trim();
    if (!candidate) return;
    setVerifying(true);
    setGateError(null);
    try {
      const res = await fetchAdminOverview(candidate);
      writeSessionSecret(candidate);
      queryClient.setQueryData(["admin-overview", candidate], res);
      setSecret(candidate);
      setSecretInput("");
    } catch (err) {
      setGateError(classifyAuthError(err));
    } finally {
      setVerifying(false);
    }
  };

  const handleLockExit = () => {
    writeSessionSecret("");
    setSecret("");
    setSecretInput("");
    setEditingRow(null);
    setGateError(null);
    queryClient.removeQueries({
      predicate: (q) => Array.isArray(q.queryKey) && String(q.queryKey[0] || "").startsWith("admin-"),
    });
  };

  // Tab 1 Query
  const stationsQ = useQuery({
    queryKey: ["admin-stations", secret, tier, stationQ, stationPage],
    queryFn: () =>
      fetchAdminStations(secret, {
        tier,
        q: stationQ || undefined,
        page: stationPage,
        pageSize: 30,
      }),
    enabled: Boolean(secret) && overviewQ.isSuccess && activeTab === "stations",
    placeholderData: keepPreviousData,
  });

  // Tab 2 Query
  const clustersQ = useQuery({
    queryKey: ["admin-clusters", secret, clusterQ],
    queryFn: () => fetchAdminClusters(secret, clusterQ),
    enabled: Boolean(secret) && overviewQ.isSuccess && activeTab === "clusters",
    placeholderData: keepPreviousData,
  });

  // Tab 3 Query
  const anomaliesQ = useQuery({
    queryKey: ["admin-anomalies", secret, anomalyQ, anomalyPage],
    queryFn: () => fetchAdminAnomalies(secret, { q: anomalyQ || undefined, page: anomalyPage }),
    enabled: Boolean(secret) && overviewQ.isSuccess && activeTab === "anomalies",
    placeholderData: keepPreviousData,
  });

  const invalidateAdminAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
    void queryClient.invalidateQueries({ queryKey: ["admin-stations"] });
    void queryClient.invalidateQueries({ queryKey: ["admin-clusters"] });
    void queryClient.invalidateQueries({ queryKey: ["admin-anomalies"] });
  };

  // Station Patch Mutation
  const patchStationMut = useMutation({
    mutationFn: (args: {
      domain: string;
      body: Parameters<typeof patchAdminStation>[2];
      closeDrawer?: boolean;
      successMsg?: string;
    }) => patchAdminStation(secret, args.domain, args.body),
    onSuccess: (_res, vars) => {
      invalidateAdminAll();
      if (vars.closeDrawer) setEditingRow(null);
      setMergingDomain(null);
      setMergeTargetBrand("");
      notify("ok", vars.successMsg || `已保存站点 ${vars.domain} 的治理配置`);
    },
    onError: (err) => {
      notify("err", err instanceof Error ? err.message : "保存失败");
    },
  });

  // Reset Override Mutation
  const resetOverrideMut = useMutation({
    mutationFn: (domain: string) => deleteAdminStationOverride(secret, domain),
    onSuccess: (_res, domain) => {
      invalidateAdminAll();
      if (editingRow?.domain === domain) setEditingRow(null);
      notify("ok", `已重置并解绑 ${domain} 的人工覆写，恢复自动采集状态`);
    },
    onError: (err) => {
      notify("err", err instanceof Error ? err.message : "重置覆写失败");
    },
  });

  // Anomaly Toggle Mutation
  const patchAnomalyMut = useMutation({
    mutationFn: (args: { row: AdminAnomalyRow; isAnomaly: boolean }) =>
      patchAdminQuoteAnomaly(secret, {
        stationDomain: args.row.station_domain,
        modelSlug: args.row.model_slug,
        groupName: args.row.group_name,
        lane: args.row.lane,
        isAnomaly: args.isAnomaly,
      }),
    onSuccess: (_res, vars) => {
      const k = anomalyKey(vars.row);
      setRecentlyReviewed((prev) => ({
        ...prev,
        [k]: { ...vars.row, is_anomaly: vars.isAnomaly ? 1 : 0 },
      }));
      void queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-anomalies"] });
      notify(
        "ok",
        vars.isAnomaly
          ? `已重新隔离 ${vars.row.station_domain} · ${vars.row.model_slug}`
          : `已审核放行 ${vars.row.station_domain} · ${vars.row.model_slug}`,
      );
    },
    onError: (err) => {
      notify("err", err instanceof Error ? err.message : "操作失败");
    },
  });

  const handleSaveDrawer = (e: FormEvent) => {
    e.preventDefault();
    if (!editingRow) return;
    if (editClusterMode === "custom" && !editCustomCluster.trim()) {
      notify("err", "请输入要归并的目标同源品牌名称，或选择「解绑为独立站」");
      return;
    }
    const parsedTopup = editTopup.trim() === "" ? null : Number(editTopup.trim());
    if (parsedTopup != null && (!Number.isFinite(parsedTopup) || parsedTopup <= 0)) {
      notify("err", "充值折算比例必须为大于 0 的数字（留空表示不覆写）");
      return;
    }
    const brandCluster =
      editClusterMode === "unbound"
        ? "__UNBOUND__"
        : editClusterMode === "custom"
          ? editCustomCluster.trim()
          : null;

    patchStationMut.mutate({
      domain: editingRow.domain,
      closeDrawer: true,
      body: {
        status: editStatus,
        isFlagged: editFlagged,
        flagReason: editFlagged ? editFlagReason.trim() || "suspect" : null,
        topupPrice: parsedTopup,
        verifLevel: editVerifLevel,
        brandCluster,
        adminNote: editAdminNote.trim() || null,
      },
    });
  };

  // Export JSON / CSV for current filtered stations
  const exportCurrentStations = (fmt: "json" | "csv") => {
    const list = stationsQ.data?.rows ?? [];
    if (list.length === 0) {
      notify("err", "当前筛选列表为空，无可导出数据");
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    if (fmt === "json") {
      const payload = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          filter: { tier, q: stationQ, page: stationPage },
          totalInFilter: stationsQ.data?.pagination.total ?? list.length,
          rows: list,
        },
        null,
        2,
      );
      triggerDownload(`relayprice-governance-${tier}-p${stationPage}-${stamp}.json`, payload, "application/json;charset=utf-8");
      notify("ok", `已导出当前页 ${list.length} 条站点治理记录 (JSON)`);
      return;
    }
    const headers: Array<keyof AdminStationRow> = [
      "domain",
      "name",
      "status",
      "grade",
      "score",
      "is_flagged",
      "flag_reason",
      "verif_level",
      "topup_price",
      "model_count",
      "group_count",
      "uptime_30d",
      "median_ms",
      "claude_mon",
      "gpt_mon",
      "ds_mon",
      "override_status",
      "override_flagged",
      "override_flag_reason",
      "override_topup_price",
      "override_verif_level",
      "brand_cluster",
      "admin_note",
      "gov_updated_at",
    ];
    const csvLines = [
      headers.join(","),
      ...list.map((r) => headers.map((h) => escapeCsvCell(r[h])).join(",")),
    ];
    triggerDownload(
      `relayprice-governance-${tier}-p${stationPage}-${stamp}.csv`,
      `\uFEFF${csvLines.join("\r\n")}`,
      "text/csv;charset=utf-8",
    );
    notify("ok", `已导出当前页 ${list.length} 条站点治理记录 (CSV)`);
  };

  const knownClusterBrands = useMemo(() => {
    const names = new Set<string>();
    for (const c of clustersQ.data?.clusters ?? []) {
      if (c.clusterKey !== "__UNBOUND__" && c.displayBrand && !c.displayBrand.includes("解绑")) {
        names.add(c.displayBrand);
      }
    }
    return Array.from(names);
  }, [clustersQ.data?.clusters]);

  // ---------- Passphrase Gate View ----------
  if (!secret || overviewQ.isError) {
    return (
      <div className="mx-auto max-w-lg py-10">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-xs">
              <Database className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900 dark:text-white">运营数据治理与镜像解绑后台</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                解耦治理层（station_governance）· 采集同步不覆盖人工决策
              </p>
            </div>
          </div>

          {gateError?.kind === "not_configured" && (
            <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50/80 p-4 text-xs leading-relaxed text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/50 dark:text-amber-200">
              <div className="flex items-center gap-1.5 font-bold text-amber-800 dark:text-amber-300">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                服务端尚未配置管理员口令（503 admin_secret_not_configured）
              </div>
              <ol className="mt-2 list-decimal space-y-1 pl-4">
                <li>
                  打开 <strong>Cloudflare Dashboard → Workers &amp; Pages → 当前项目 → Settings → Environment variables</strong>
                </li>
                <li>
                  新增加密环境变量 <code className="rounded bg-amber-100 px-1 py-0.5 font-mono dark:bg-amber-900">ADMIN_SECRET</code>
                  （推荐独立治理口令）或配置 <code className="rounded bg-amber-100 px-1 py-0.5 font-mono dark:bg-amber-900">INGEST_SECRET</code>
                </li>
                <li>
                  本地开发可在 Worker 目录 <code className="rounded bg-amber-100 px-1 py-0.5 font-mono dark:bg-amber-900">.dev.vars</code> 中写入{" "}
                  <code className="font-mono">ADMIN_SECRET=你的强口令</code>，生效后重新输入即可解锁。
                </li>
              </ol>
            </div>
          )}

          {gateError?.kind === "unauthorized" && (
            <div className="mt-5 rounded-xl border border-rose-200 bg-rose-50/80 p-4 text-xs leading-relaxed text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-200">
              <div className="flex items-center gap-1.5 font-bold">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                管理员口令校验未通过（401 未授权）
              </div>
              <p className="mt-1">
                请确认输入的口令与 Cloudflare Pages / Worker 环境变量中配置的{" "}
                <code className="rounded bg-rose-100 px-1 py-0.5 font-mono dark:bg-rose-900">ADMIN_SECRET</code> 或{" "}
                <code className="rounded bg-rose-100 px-1 py-0.5 font-mono dark:bg-rose-900">INGEST_SECRET</code> 一致。
              </p>
            </div>
          )}

          {gateError?.kind === "other" && (
            <div className="mt-5 rounded-xl border border-rose-200 bg-rose-50/80 p-3.5 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-200">
              校验请求异常：{gateError.message}
            </div>
          )}

          <form onSubmit={handleUnlock} className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                管理员口令（ADMIN_SECRET 或 INGEST_SECRET）
              </label>
              <div className="relative mt-1.5">
                <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type={showSecret ? "text" : "password"}
                  value={secretInput}
                  onChange={(e) => setSecretInput(e.target.value)}
                  placeholder="输入管理员 Bearer 口令..."
                  autoComplete="off"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-10 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
                <button
                  type="button"
                  onClick={() => setShowSecret((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  aria-label={showSecret ? "隐藏口令" : "显示口令"}
                >
                  {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={verifying || !secretInput.trim()}
              className="w-full rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-50"
            >
              {verifying ? "正在向服务端核验口令…" : "验证并进入数据治理台"}
            </button>
          </form>

          <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3.5 text-[11.5px] text-slate-400 dark:border-slate-800">
            <span>安全策略：口令仅存 sessionStorage，关闭标签页自动销毁</span>
            <Link href="/" className="text-blue-600 hover:underline dark:text-blue-400">
              返回前台首页
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (overviewQ.isLoading || !overviewQ.data) {
    return <div className="py-20 text-center text-sm text-slate-400">正在验证会话并加载全库治理概览…</div>;
  }

  const { counts, lastIngestAt, dataVersion } = overviewQ.data;

  const funnelCards: Array<{
    label: string;
    value: number;
    tone: string;
    onClick: () => void;
  }> = [
    {
      label: "全库索引",
      value: counts.totalIndexed,
      tone: "text-slate-900 dark:text-white",
      onClick: () => {
        setActiveTab("stations");
        setTier("all");
        setStationPage(1);
      },
    },
    {
      label: "公开比价",
      value: counts.pricedActive,
      tone: "text-blue-600 dark:text-blue-400",
      onClick: () => {
        setActiveTab("stations");
        setTier("priced");
        setStationPage(1);
      },
    },
    {
      label: "存活网关·待验价",
      value: counts.gatewayOnly,
      tone: "text-indigo-600 dark:text-indigo-400",
      onClick: () => {
        setActiveTab("stations");
        setTier("gateway");
        setStationPage(1);
      },
    },
    {
      label: "停服或隐藏",
      value: counts.closedOrHidden,
      tone: "text-slate-500 dark:text-slate-400",
      onClick: () => {
        setActiveTab("stations");
        setTier("closed");
        setStationPage(1);
      },
    },
    {
      label: "风险隔离",
      value: counts.flaggedCount,
      tone: "text-rose-600 dark:text-rose-400",
      onClick: () => {
        setActiveTab("stations");
        setTier("flagged");
        setStationPage(1);
      },
    },
    {
      label: "实测认证",
      value: counts.verifiedCount,
      tone: "text-emerald-600 dark:text-emerald-400",
      onClick: () => {
        setActiveTab("stations");
        setTier("priced");
        setStationPage(1);
      },
    },
    {
      label: "异常报价",
      value: counts.anomalyQuotes,
      tone: "text-amber-600 dark:text-amber-400",
      onClick: () => setActiveTab("anomalies"),
    },
    {
      label: "人工治理覆写",
      value: counts.governanceOverrides,
      tone: "text-violet-600 dark:text-violet-400",
      onClick: () => {
        setActiveTab("stations");
        setTier("overridden");
        setStationPage(1);
      },
    },
    {
      label: "已解绑镜像",
      value: counts.unboundMirrors,
      tone: "text-teal-600 dark:text-teal-400",
      onClick: () => {
        setActiveTab("stations");
        setTier("unbound");
        setStationPage(1);
      },
    },
  ];

  const stationRows = stationsQ.data?.rows ?? [];
  const stationPag = stationsQ.data?.pagination ?? { page: 1, pageSize: 30, total: 0, totalPages: 1 };
  const clusters: AdminClusterGroup[] = clustersQ.data?.clusters ?? [];
  const anomalyRows = anomaliesQ.data?.rows ?? [];
  const anomalyPag = anomaliesQ.data?.pagination ?? { page: 1, pageSize: 50, total: 0, totalPages: 1 };
  const releasedList = Object.values(recentlyReviewed).filter((r) => r.is_anomaly === 0);

  return (
    <div className="space-y-5">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed right-5 top-20 z-50 flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-semibold shadow-lg ${
            toast.tone === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
              : "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-200"
          }`}
        >
          {toast.tone === "ok" ? <Check className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Top Bar & Metadata */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
              <Database className="h-3.5 w-3.5" /> 解耦数据治理与镜像解绑控制台
            </div>
            <h1 className="mt-1.5 text-xl font-bold text-slate-900 sm:text-2xl dark:text-white tnum">
              全库 {counts.totalIndexed.toLocaleString("zh-CN")} 站生命周期治理看板
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400 tnum">
              <span>收录模型：{counts.totalModels.toLocaleString("zh-CN")} 款</span>
              <span>
                最新采集时间：
                <strong className="font-medium text-slate-700 dark:text-slate-300">
                  {lastIngestAt ? `${lastIngestAt}（${formatRelativeTime(lastIngestAt) || "已同步"}）` : "暂无记录"}
                </strong>
              </span>
              <span>
                数据版本：<code className="font-mono text-slate-700 dark:text-slate-300">{dataVersion || "—"}</code>
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={invalidateAdminAll}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${overviewQ.isFetching ? "animate-spin" : ""}`} />
              刷新数据
            </button>
            <button
              type="button"
              onClick={handleLockExit}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/80 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-300"
            >
              <LogOut className="h-3.5 w-3.5" /> 锁定退出
            </button>
          </div>
        </div>

        {/* 9-Metric Lifecycle Funnel Grid */}
        <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-9 tnum">
          {funnelCards.map((card) => (
            <button
              key={card.label}
              type="button"
              onClick={card.onClick}
              className="flex flex-col justify-between rounded-xl border border-slate-200/80 bg-slate-50/60 p-3 text-left transition-all hover:border-blue-300 hover:bg-white hover:shadow-xs dark:border-slate-800 dark:bg-slate-950/50 dark:hover:border-blue-800 dark:hover:bg-slate-900"
            >
              <span className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">{card.label}</span>
              <span className={`mt-1.5 text-[17px] font-extrabold ${card.tone}`}>
                {card.value.toLocaleString("zh-CN")}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* 3 Core Governance Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveTab("stations")}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-[13.5px] font-semibold transition-colors ${
            activeTab === "stations"
              ? "bg-blue-600 text-white shadow-xs"
              : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
          }`}
        >
          <Edit3 className="h-4 w-4" />
          站点治理与上下架
          <span className="rounded-full bg-black/10 px-1.5 py-0.2 text-[11px] tnum dark:bg-white/15">
            {counts.totalIndexed.toLocaleString("zh-CN")}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("clusters")}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-[13.5px] font-semibold transition-colors ${
            activeTab === "clusters"
              ? "bg-blue-600 text-white shadow-xs"
              : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
          }`}
        >
          <GitFork className="h-4 w-4" />
          同源镜像绑定与解绑
          {counts.unboundMirrors > 0 && (
            <span className="rounded-full bg-black/10 px-1.5 py-0.2 text-[11px] tnum dark:bg-white/15">
              已解绑 {counts.unboundMirrors}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("anomalies")}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-[13.5px] font-semibold transition-colors ${
            activeTab === "anomalies"
              ? "bg-blue-600 text-white shadow-xs"
              : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
          }`}
        >
          <AlertTriangle className="h-4 w-4" />
          异常报价审核
          <span className="rounded-full bg-black/10 px-1.5 py-0.2 text-[11px] tnum dark:bg-white/15">
            {counts.anomalyQuotes.toLocaleString("zh-CN")}
          </span>
        </button>
      </div>

      {/* ================= TAB 1: STATIONS GOVERNANCE ================= */}
      {activeTab === "stations" && (
        <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
          {/* Tier Pills + Search + Export */}
          <div className="space-y-3 border-b border-slate-100 p-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {STATION_TIERS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setTier(t.id);
                      setStationPage(1);
                    }}
                    className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                      tier === t.id
                        ? "bg-blue-600 text-white"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200/80 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => exportCurrentStations("csv")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <Download className="h-3.5 w-3.5" /> 导出 CSV
                </button>
                <button
                  type="button"
                  onClick={() => exportCurrentStations("json")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <Download className="h-3.5 w-3.5" /> 导出 JSON
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative min-w-[260px] flex-1 sm:max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={stationQInput}
                  onChange={(e) => setStationQInput(e.target.value)}
                  placeholder="检索全库 22,320 站域名、站点名称或备注..."
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-8 text-xs text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                {stationQInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setStationQInput("");
                      setStationQ("");
                      setStationPage(1);
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div className="text-xs text-slate-500 tnum">
                当前命中 <strong className="text-slate-800 dark:text-slate-200">{stationPag.total.toLocaleString("zh-CN")}</strong> 站 · 点击任意行打开治理抽屉
              </div>
            </div>
          </div>

          {stationsQ.isLoading ? (
            <div className="py-16 text-center text-sm text-slate-400">正在查询站点库…</div>
          ) : stationRows.length === 0 ? (
            <div className="py-16 text-center text-sm text-slate-500">该分层与搜索条件下暂无匹配站点</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/60 text-[11.5px] font-bold text-slate-500 dark:border-slate-800 dark:bg-slate-950/40">
                    <th className="py-2.5 pl-4 pr-3">站点 / 域名</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">状态 / 风险标黑</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">充值折算 / 实测等级</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">同源集群绑定</th>
                    <th className="hidden lg:table-cell px-3 py-2.5 whitespace-nowrap">模型 / 三旗舰月估</th>
                    <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">治理操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {stationRows.map((r) => {
                    const stBadge = formatStatusBadge(r.status);
                    const overridden = hasGovernanceOverride(r);
                    return (
                      <tr
                        key={r.domain}
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest("a,button")) return;
                          openEditor(r);
                        }}
                        className="cursor-pointer hover:bg-blue-50/35 dark:hover:bg-slate-800/40"
                      >
                        <td className="py-3 pl-4 pr-3">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {r.name || r.domain}
                            </span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.2 text-[10.5px] font-semibold text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                              {r.grade} · {Number(r.score || 0).toFixed(0)}分
                            </span>
                            {overridden && (
                              <span className="rounded bg-violet-50 px-1.5 py-0.2 text-[10.5px] font-semibold text-violet-700 ring-1 ring-violet-200 dark:bg-violet-950/60 dark:text-violet-300 dark:ring-violet-800">
                                人工覆写
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 font-mono text-[11.5px] text-slate-500">
                            <span>{r.domain}</span>
                            <Link
                              href={`/site/${encodeURIComponent(r.domain)}`}
                              className="inline-flex items-center gap-0.5 font-sans text-[11px] text-blue-600 hover:underline dark:text-blue-400"
                            >
                              前台页 <ExternalLink className="h-2.5 w-2.5" />
                            </Link>
                          </div>
                          {r.admin_note && (
                            <div className="mt-1 max-w-xs truncate text-[11px] text-violet-700 dark:text-violet-300">
                              备注：{r.admin_note}
                            </div>
                          )}
                        </td>

                        <td className="px-3 py-3 whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <span className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-semibold ${stBadge.cls}`}>
                              {stBadge.label}
                            </span>
                            {r.is_flagged === 1 ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900">
                                <ShieldAlert className="h-3 w-3" /> 标黑: {r.flag_reason || "异常风险"}
                              </span>
                            ) : (
                              <span className="text-[11px] text-slate-400">未标黑</span>
                            )}
                          </div>
                        </td>

                        <td className="px-3 py-3 whitespace-nowrap tnum">
                          <div className="font-semibold text-slate-800 dark:text-slate-200">
                            {r.topup_price != null ? `¥${r.topup_price} = $1` : "标准 1:1 / 未设"}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            实测等级：<strong className="text-slate-700 dark:text-slate-300">{r.verif_level || "L0"}</strong>
                          </div>
                        </td>

                        <td className="px-3 py-3 whitespace-nowrap">
                          {r.brand_cluster === "__UNBOUND__" ? (
                            <span className="inline-flex items-center gap-1 rounded-md bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-700 ring-1 ring-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-900">
                              <Unlink className="h-3 w-3" /> 已解绑独立站
                            </span>
                          ) : r.brand_cluster ? (
                            <span className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 ring-1 ring-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-900">
                              <Link2 className="h-3 w-3" /> 绑定: {r.brand_cluster}
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-400">自动识别合并</span>
                          )}
                        </td>

                        <td className="hidden lg:table-cell px-3 py-3 whitespace-nowrap tnum text-[11.5px] text-slate-600 dark:text-slate-300">
                          <div>{r.model_count} 款模型 · {r.group_count} 组</div>
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            C:{fmtMoney(r.claude_mon)} · G:{fmtMoney(r.gpt_mon)} · DS:{fmtMoney(r.ds_mon)}
                          </div>
                        </td>

                        <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {overridden && (
                              <button
                                type="button"
                                disabled={resetOverrideMut.isPending}
                                onClick={() => resetOverrideMut.mutate(r.domain)}
                                className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[11.5px] font-semibold text-amber-800 hover:bg-amber-100 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300"
                                title="清除人工治理覆写，恢复自动采集值与默认合并"
                              >
                                <RotateCcw className="h-3 w-3" /> 重置覆写
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openEditor(r)}
                              className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1 text-[11.5px] font-semibold text-blue-700 hover:bg-blue-600 hover:text-white dark:bg-blue-950/70 dark:text-blue-300 dark:hover:bg-blue-600"
                            >
                              <Edit3 className="h-3 w-3" /> 编辑
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {stationPag.totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
              <span className="tnum">
                第 <strong>{stationPag.page}</strong> / {stationPag.totalPages.toLocaleString("zh-CN")} 页 · 共{" "}
                <strong>{stationPag.total.toLocaleString("zh-CN")}</strong> 站
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={stationPage <= 1}
                  onClick={() => setStationPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
                >
                  <ChevronLeft className="h-3.5 w-3.5" /> 上一页
                </button>
                <button
                  type="button"
                  disabled={stationPage >= stationPag.totalPages}
                  onClick={() => setStationPage((p) => Math.min(stationPag.totalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
                >
                  下一页 <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================= TAB 2: MIRROR CLUSTERS BINDING / UNBINDING ================= */}
      {activeTab === "clusters" && (
        <div className="space-y-4">
          <datalist id="admin-known-brands">
            {knownClusterBrands.map((b) => (
              <option key={b} value={b} />
            ))}
          </datalist>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <div className="relative min-w-[260px] flex-1 sm:max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={clusterQInput}
                onChange={(e) => setClusterQInput(e.target.value)}
                placeholder="搜同源品牌名或域名（如 兔子API、Kunkunout API）..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-8 text-xs text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              {clusterQInput && (
                <button
                  type="button"
                  onClick={() => {
                    setClusterQInput("");
                    setClusterQ("");
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              默认自动折叠同名镜像站；误合并撞名站点可一键<strong>解绑为独立站</strong>（<code>__UNBOUND__</code>），或手动归并到指定品牌集群。
            </p>
          </div>

          {clustersQ.isLoading ? (
            <div className="rounded-2xl border border-slate-200 bg-white py-16 text-center text-sm text-slate-400 dark:border-slate-800 dark:bg-slate-900">
              正在聚合全网同源品牌集群…
            </div>
          ) : clusters.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white py-16 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
              暂无匹配的多域名同源集群或已解绑记录
            </div>
          ) : (
            <div className="space-y-3">
              {clusters.map((cluster) => {
                const isUnboundGroup =
                  cluster.clusterKey === "__UNBOUND__" || cluster.clusterKey.toLowerCase().includes("unbound");
                return (
                  <div
                    key={cluster.clusterKey}
                    className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/40">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-900 dark:text-white">
                          {cluster.displayBrand || cluster.clusterKey}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tnum ${
                            isUnboundGroup
                              ? "bg-teal-50 text-teal-700 ring-1 ring-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-900"
                              : "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                          }`}
                        >
                          {isUnboundGroup ? `已手动解绑独立 · ${cluster.count} 站` : `同源集群 · ${cluster.count} 个域名`}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-slate-400">key: {cluster.clusterKey}</span>
                    </div>

                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {cluster.domains.map((d) => {
                        const isUnbound = d.brandCluster === "__UNBOUND__";
                        const hasManualCluster = d.brandCluster != null && d.brandCluster !== "";
                        const isMergingThis = mergingDomain === d.domain;

                        return (
                          <div
                            key={d.domain}
                            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                          >
                            <div className="min-w-[220px] flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-mono text-[13px] font-semibold text-slate-900 dark:text-white">
                                  {d.domain}
                                </span>
                                <span className="text-slate-600 dark:text-slate-300">({d.name || "未命名"})</span>
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 tnum dark:bg-slate-800 dark:text-slate-300">
                                  {Number(d.score || 0).toFixed(0)}分 · {d.modelCount} 模型
                                </span>
                                {d.isFlagged && (
                                  <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[11px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                                    风险标黑
                                  </span>
                                )}
                                {isUnbound ? (
                                  <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[11px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                                    已解绑独立 (__UNBOUND__)
                                  </span>
                                ) : hasManualCluster ? (
                                  <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                                    手动归并: {d.brandCluster}
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-slate-400">自动合并</span>
                                )}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {/* 1. Unbind as Independent Station */}
                              <button
                                type="button"
                                disabled={isUnbound || patchStationMut.isPending}
                                onClick={() =>
                                  patchStationMut.mutate({
                                    domain: d.domain,
                                    body: { brandCluster: "__UNBOUND__" },
                                    successMsg: `已将 ${d.domain} 解绑为独立站点 (__UNBOUND__)`,
                                  })
                                }
                                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 font-semibold transition-colors ${
                                  isUnbound
                                    ? "bg-teal-50 text-teal-700 opacity-60 dark:bg-teal-950/40 dark:text-teal-400"
                                    : "border border-teal-200 bg-teal-50/80 text-teal-800 hover:bg-teal-600 hover:text-white dark:border-teal-800 dark:bg-teal-950/60 dark:text-teal-300 dark:hover:bg-teal-600"
                                }`}
                              >
                                <Unlink className="h-3 w-3" />
                                {isUnbound ? "已解绑独立" : "解绑为独立站"}
                              </button>

                              {/* 2. Restore Automatic Merge */}
                              <button
                                type="button"
                                disabled={!hasManualCluster || patchStationMut.isPending}
                                onClick={() =>
                                  patchStationMut.mutate({
                                    domain: d.domain,
                                    body: { brandCluster: null },
                                    successMsg: `已将 ${d.domain} 恢复为按站名自动合并`,
                                  })
                                }
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                              >
                                <RotateCcw className="h-3 w-3" />
                                恢复自动合并
                              </button>

                              {/* 3. Manually Merge into Another Brand */}
                              {isMergingThis ? (
                                <div className="inline-flex items-center gap-1">
                                  <input
                                    type="text"
                                    list="admin-known-brands"
                                    value={mergeTargetBrand}
                                    onChange={(e) => setMergeTargetBrand(e.target.value)}
                                    placeholder="输入目标品牌名..."
                                    className="w-36 rounded-lg border border-blue-400 bg-white px-2 py-1 text-xs focus:outline-none dark:bg-slate-950 dark:text-white"
                                    autoFocus
                                  />
                                  <button
                                    type="button"
                                    disabled={!mergeTargetBrand.trim() || patchStationMut.isPending}
                                    onClick={() =>
                                      patchStationMut.mutate({
                                        domain: d.domain,
                                        body: { brandCluster: mergeTargetBrand.trim() },
                                        successMsg: `已将 ${d.domain} 手动归并至品牌「${mergeTargetBrand.trim()}」`,
                                      })
                                    }
                                    className="rounded-lg bg-blue-600 px-2.5 py-1 font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
                                  >
                                    确认
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setMergingDomain(null);
                                      setMergeTargetBrand("");
                                    }}
                                    className="rounded-lg border border-slate-200 px-2 py-1 text-slate-500 hover:bg-slate-100 dark:border-slate-700"
                                  >
                                    取消
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMergingDomain(d.domain);
                                    setMergeTargetBrand(
                                      d.brandCluster && d.brandCluster !== "__UNBOUND__" ? d.brandCluster : "",
                                    );
                                  }}
                                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1.5 font-semibold text-indigo-700 hover:bg-indigo-600 hover:text-white dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-600"
                                >
                                  <Link2 className="h-3 w-3" />
                                  手动归并到其他品牌
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================= TAB 3: ANOMALY QUOTES REVIEW ================= */}
      {activeTab === "anomalies" && (
        <div className="space-y-4">
          {/* Recently Released Tray (supports immediate one-click Re-isolation!) */}
          {releasedList.length > 0 && (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/30">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-emerald-800 dark:text-emerald-300">
                  本次会话已审核放行（{releasedList.length} 条）· 支持随时一键重新隔离
                </span>
              </div>
              <div className="mt-2.5 divide-y divide-emerald-200/60 dark:divide-emerald-900/50">
                {releasedList.map((r) => (
                  <div key={anomalyKey(r)} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {r.station_name || r.station_domain}
                      </span>
                      <span className="font-mono text-slate-500">({r.station_domain})</span>
                      <span className="rounded bg-white px-1.5 py-0.5 font-mono text-slate-700 dark:bg-slate-900 dark:text-slate-200">
                        {r.model_slug}
                      </span>
                      <span className="text-slate-500">
                        分组 {r.group_name} ({r.lane}) · 输入 {fmtMoney(r.input_cny)} / 输出 {fmtMoney(r.output_cny)}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={patchAnomalyMut.isPending}
                      onClick={() => patchAnomalyMut.mutate({ row: r, isAnomaly: true })}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 font-semibold text-rose-700 hover:bg-rose-600 hover:text-white dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300"
                    >
                      <ShieldAlert className="h-3 w-3" /> 重新隔离
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4 dark:border-slate-800">
              <div className="relative min-w-[260px] flex-1 sm:max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={anomalyQInput}
                  onChange={(e) => setAnomalyQInput(e.target.value)}
                  placeholder="按站点域名、站名或模型 slug 搜索异常隔离报价..."
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pl-9 pr-8 text-xs text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                {anomalyQInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setAnomalyQInput("");
                      setAnomalyQ("");
                      setAnomalyPage(1);
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div className="text-xs text-slate-500 tnum">
                当前隔离报价共 <strong className="text-slate-800 dark:text-slate-200">{anomalyPag.total.toLocaleString("zh-CN")}</strong> 条
              </div>
            </div>

            {anomaliesQ.isLoading ? (
              <div className="py-16 text-center text-sm text-slate-400">正在加载异常隔离报价列表…</div>
            ) : anomalyRows.length === 0 ? (
              <div className="py-16 text-center text-sm text-slate-500">当前没有匹配的异常隔离报价</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/60 text-[11.5px] font-bold text-slate-500 dark:border-slate-800 dark:bg-slate-950/40">
                      <th className="py-2.5 pl-4 pr-3">站点</th>
                      <th className="px-3 py-2.5">模型标识</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">分组 / 渠道 / 计费</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">输入 / 输出 / 月估（¥）</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">当前状态</th>
                      <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">审核操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {anomalyRows.map((r) => {
                      const k = anomalyKey(r);
                      const localState = recentlyReviewed[k];
                      const isCurrentlyAnomaly = localState ? localState.is_anomaly === 1 : r.is_anomaly === 1;

                      return (
                        <tr key={k} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                          <td className="py-3 pl-4 pr-3">
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {r.station_name || r.station_domain}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500">{r.station_domain}</div>
                          </td>
                          <td className="px-3 py-3 font-mono text-[12px] font-semibold text-blue-700 dark:text-blue-300">
                            {r.model_slug}
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                              {r.group_name}
                            </span>
                            <span className="ml-1.5 text-slate-500">
                              {r.lane} · {r.kind}
                            </span>
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap tnum">
                            <span>输入 {fmtMoney(r.input_cny)}</span>
                            <span className="mx-1.5 text-slate-300">/</span>
                            <span>输出 {fmtMoney(r.output_cny)}</span>
                            <span className="mx-1.5 text-slate-300">·</span>
                            <strong className="text-rose-600 dark:text-rose-400">月估 {fmtMoney(r.monthly_cny)}</strong>
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            {isCurrentlyAnomaly ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900">
                                已隔离 (is_anomaly=1)
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900">
                                已放行 (is_anomaly=0)
                              </span>
                            )}
                          </td>
                          <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                            {isCurrentlyAnomaly ? (
                              <button
                                type="button"
                                disabled={patchAnomalyMut.isPending}
                                onClick={() => patchAnomalyMut.mutate({ row: r, isAnomaly: false })}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
                              >
                                <ShieldCheck className="h-3.5 w-3.5" /> 审核放行
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={patchAnomalyMut.isPending}
                                onClick={() => patchAnomalyMut.mutate({ row: r, isAnomaly: true })}
                                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-600 hover:text-white disabled:opacity-40 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                              >
                                <ShieldAlert className="h-3.5 w-3.5" /> 重新隔离
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {anomalyPag.totalPages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
                <span className="tnum">
                  第 <strong>{anomalyPag.page}</strong> / {anomalyPag.totalPages} 页 · 共{" "}
                  <strong>{anomalyPag.total.toLocaleString("zh-CN")}</strong> 条
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={anomalyPage <= 1}
                    onClick={() => setAnomalyPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" /> 上一页
                  </button>
                  <button
                    type="button"
                    disabled={anomalyPage >= anomalyPag.totalPages}
                    onClick={() => setAnomalyPage((p) => Math.min(anomalyPag.totalPages, p + 1))}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
                  >
                    下一页 <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================= STATION GOVERNANCE DRAWER MODAL ================= */}
      {editingRow && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingRow(null);
          }}
        >
          <div className="flex h-full w-full max-w-lg flex-col overflow-y-auto border-l border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
              <div>
                <div className="text-xs font-semibold text-blue-600 dark:text-blue-400">站点人工治理覆写</div>
                <h2 className="mt-0.5 text-lg font-bold text-slate-900 dark:text-white">
                  {editingRow.name || editingRow.domain}
                </h2>
                <div className="font-mono text-xs text-slate-500">{editingRow.domain}</div>
                {editingRow.gov_updated_at && (
                  <div className="mt-1 text-[11px] text-violet-600 dark:text-violet-400">
                    上次人工治理更新：{editingRow.gov_updated_at}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setEditingRow(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
                aria-label="关闭抽屉"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveDrawer} className="mt-5 flex-1 space-y-5 text-xs">
              {/* 1. Status */}
              <div>
                <label className="block font-bold text-slate-800 dark:text-slate-200">1. 上下架与展示状态</label>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {[
                    { val: "active", title: "active · 上架", desc: "公开参与全站比价" },
                    { val: "hidden", title: "hidden · 隐藏", desc: "前台隐藏但保留索引" },
                    { val: "closed", title: "closed · 停服", desc: "标记站点已关停下线" },
                  ].map((opt) => (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => setEditStatus(opt.val)}
                      className={`rounded-xl border p-2.5 text-left transition-all ${
                        editStatus === opt.val
                          ? "border-blue-600 bg-blue-50/70 ring-2 ring-blue-500/20 dark:border-blue-500 dark:bg-blue-950/40"
                          : "border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/60"
                      }`}
                    >
                      <div className="font-bold text-slate-900 dark:text-white">{opt.title}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500">{opt.desc}</div>
                    </button>
                  ))}
                </div>
                {editingRow.status === "gateway" && editStatus === "gateway" && (
                  <p className="mt-1.5 text-[11px] text-blue-600 dark:text-blue-400">
                    当前为存活网关待验价状态（gateway），点击上方任一状态即可人工指定上下架。
                  </p>
                )}
              </div>

              {/* 2. Risk Flag & Reason */}
              <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800 dark:text-slate-200">2. 风险标黑隔离</span>
                  <button
                    type="button"
                    onClick={() => setEditFlagged((v) => !v)}
                    className={`rounded-lg px-3 py-1 font-bold transition-colors ${
                      editFlagged
                        ? "bg-rose-600 text-white"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {editFlagged ? "已开启风险标黑" : "未标黑（正常）"}
                  </button>
                </div>

                {editFlagged && (
                  <div className="mt-3 space-y-2">
                    <div className="flex flex-wrap gap-1.5">
                      {FLAG_PRESETS.map((p) => (
                        <button
                          key={p.code}
                          type="button"
                          onClick={() => setEditFlagReason(`${p.code}: ${p.label}`)}
                          className="rounded-md border border-rose-200 bg-rose-50/70 px-2 py-0.5 text-[11px] font-medium text-rose-800 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-300"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <input
                      type="text"
                      value={editFlagReason}
                      onChange={(e) => setEditFlagReason(e.target.value)}
                      placeholder="输入中文风险说明或规范代码（如 downgraded / 实测降智）..."
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-rose-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                )}
              </div>

              {/* 3. Topup Ratio Correction */}
              <div>
                <label className="block font-bold text-slate-800 dark:text-slate-200">
                  3. 修正充值折算比例（¥ = $1 站内额度）
                </label>
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={editTopup}
                    onChange={(e) => setEditTopup(e.target.value)}
                    placeholder="留空不覆写（例如 0.72 表示 ¥0.72=$1）"
                    className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs tnum focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                  {["0.7", "1", "2", "7.3"].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setEditTopup(preset)}
                      className="rounded-lg border border-slate-200 px-2 py-1.5 font-mono text-[11px] hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                    >
                      ¥{preset}
                    </button>
                  ))}
                  {editTopup && (
                    <button
                      type="button"
                      onClick={() => setEditTopup("")}
                      className="rounded-lg px-2 py-1.5 text-[11px] text-slate-400 hover:text-slate-700"
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>

              {/* 4. Manual Verification Level */}
              <div>
                <label className="block font-bold text-slate-800 dark:text-slate-200">4. 人工实测认证等级</label>
                <div className="mt-1.5 grid grid-cols-2 gap-2">
                  {VERIF_LEVELS.map((lv) => (
                    <button
                      key={lv.value}
                      type="button"
                      onClick={() => setEditVerifLevel(lv.value)}
                      className={`rounded-xl border px-3 py-2 text-left font-semibold transition-all ${
                        editVerifLevel === lv.value
                          ? "border-blue-600 bg-blue-50/70 text-blue-700 dark:border-blue-500 dark:bg-blue-950/50 dark:text-blue-300"
                          : "border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                      }`}
                    >
                      {lv.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* 5. Homogeneous Brand Cluster Binding / Unbinding */}
              <div>
                <label className="block font-bold text-slate-800 dark:text-slate-200">
                  5. 同源镜像集群绑定与解绑
                </label>
                <div className="mt-1.5 grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setEditClusterMode("auto")}
                    className={`rounded-xl border p-2.5 text-left ${
                      editClusterMode === "auto"
                        ? "border-blue-600 bg-blue-50/70 font-bold text-blue-700 dark:border-blue-500 dark:bg-blue-950/50 dark:text-blue-300"
                        : "border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                    }`}
                  >
                    <div>自动识别</div>
                    <div className="mt-0.5 text-[10.5px] font-normal text-slate-500">默认同名折叠</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditClusterMode("unbound")}
                    className={`rounded-xl border p-2.5 text-left ${
                      editClusterMode === "unbound"
                        ? "border-teal-600 bg-teal-50/70 font-bold text-teal-800 dark:border-teal-500 dark:bg-teal-950/50 dark:text-teal-300"
                        : "border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                    }`}
                  >
                    <div>解绑独立站</div>
                    <div className="mt-0.5 font-mono text-[10.5px] font-normal text-slate-500">__UNBOUND__</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditClusterMode("custom")}
                    className={`rounded-xl border p-2.5 text-left ${
                      editClusterMode === "custom"
                        ? "border-indigo-600 bg-indigo-50/70 font-bold text-indigo-700 dark:border-indigo-500 dark:bg-indigo-950/50 dark:text-indigo-300"
                        : "border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                    }`}
                  >
                    <div>自定义归并</div>
                    <div className="mt-0.5 text-[10.5px] font-normal text-slate-500">指定品牌集群</div>
                  </button>
                </div>

                {editClusterMode === "custom" && (
                  <input
                    type="text"
                    value={editCustomCluster}
                    onChange={(e) => setEditCustomCluster(e.target.value)}
                    placeholder="输入同源品牌集群名（如 兔子API、Kunkunout API）..."
                    className="mt-2 w-full rounded-xl border border-indigo-300 bg-slate-50 px-3 py-2 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-indigo-700 dark:bg-slate-950 dark:text-white"
                  />
                )}
              </div>

              {/* 6. Admin Note */}
              <div>
                <label className="block font-bold text-slate-800 dark:text-slate-200">6. 运维治理备注</label>
                <textarea
                  rows={3}
                  value={editAdminNote}
                  onChange={(e) => setEditAdminNote(e.target.value)}
                  placeholder="记录人工核查结论、解绑原因或用户反馈线索（仅后台可见）..."
                  className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>

              {/* Footer Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
                <button
                  type="button"
                  disabled={resetOverrideMut.isPending}
                  onClick={() => resetOverrideMut.mutate(editingRow.domain)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-40 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  重置/解绑人工覆写
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingRow(null)}
                    className="rounded-xl border border-slate-200 px-3.5 py-2 font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={patchStationMut.isPending}
                    className="rounded-xl bg-blue-600 px-4 py-2 font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
                  >
                    {patchStationMut.isPending ? "保存中…" : "保存治理覆写"}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
