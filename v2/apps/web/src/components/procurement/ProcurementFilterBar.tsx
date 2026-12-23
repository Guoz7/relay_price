import { Download, Grid2x2, Plus, RotateCcw, Search } from "lucide-react";
import type { ProcurementProjectSummary, RateGradeCode } from "../../lib/api";
import { RATE_GRADE_META } from "../../lib/procurementFramework";
import type {
  ProcurementCandidateRowWithEnterprise,
  ProcurementSortKey,
  RateFilterValue,
} from "./ProcurementTypes";

interface Props {
  activeProject: ProcurementProjectSummary;
  allRows: ProcurementCandidateRowWithEnterprise[];
  filteredRows: ProcurementCandidateRowWithEnterprise[];
  stageFilter: string;
  onStageFilterChange: (stage: string) => void;
  rateFilter: RateFilterValue;
  onRateFilterChange: (rate: RateFilterValue) => void;
  kindFilter: "all" | "call" | "token";
  onKindFilterChange: (kind: "all" | "call" | "token") => void;
  contactOnly: boolean;
  onContactOnlyChange: (v: boolean) => void;
  peak98Only: boolean;
  onPeak98OnlyChange: (v: boolean) => void;
  search: string;
  onSearchChange: (q: string) => void;
  sortBy: ProcurementSortKey;
  onSortByChange: (sort: ProcurementSortKey) => void;
  pageSize: 20 | 50 | 100;
  onPageSizeChange: (size: 20 | 50 | 100) => void;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  selectedCount: number;
  batchPending: boolean;
  onOpenMultiWorkspace: () => void;
  onNewManualDecision: () => void;
  onBatchPilot: () => void;
  onBatchReject: () => void;
  onExportGate2Yaml: () => void;
  onExportInquiries: () => void;
  onExportCsv: () => void;
}

const RATE_OPTIONS: Array<{ value: RateFilterValue; label: string }> = [
  { value: "all", label: "全部汇率等级" },
  { value: "trusted", label: "仅看已核汇率" },
  ...((["L-A", "L-B", "L-C", "L-D", "UNKNOWN"] as RateGradeCode[]).map((code) => ({
    value: code,
    label: RATE_GRADE_META[code].label,
  }))),
];

export function ProcurementFilterBar({
  activeProject,
  allRows,
  filteredRows,
  stageFilter,
  onStageFilterChange,
  rateFilter,
  onRateFilterChange,
  kindFilter,
  onKindFilterChange,
  contactOnly,
  onContactOnlyChange,
  peak98Only,
  onPeak98OnlyChange,
  search,
  onSearchChange,
  sortBy,
  onSortByChange,
  pageSize,
  onPageSizeChange,
  hasActiveFilters,
  onResetFilters,
  selectedCount,
  batchPending,
  onOpenMultiWorkspace,
  onNewManualDecision,
  onBatchPilot,
  onBatchReject,
  onExportGate2Yaml,
  onExportInquiries,
  onExportCsv,
}: Props) {
  const sopCount = allRows.filter(
    (x) => x.sourceBase !== "market_base" && x.stage !== "trap_rejected",
  ).length;
  const bigScaleCount = allRows.filter((x) => {
    if (x.stage === "trap_rejected") return false;
    const pt = x.publicTelemetry;
    return (
      (pt?.dailyAvgTokens ?? 0) >= 10e9 ||
      (pt?.perf24hReqs ?? 0) >= 50_000 ||
      ((pt?.modelPerf24h?.sr ?? 0) >= 65 &&
        ((pt?.modelPerf24h?.reqs ?? 0) >= 1000 || (x.trafficRank ?? 9_999_999) <= 100_000))
    );
  }).length;
  const peak98Count = allRows.filter((x) => (x.enterprise?.stability?.peakRate ?? -1) >= 98).length;

  const stageTabs: Array<[string, string]> = [
    ["active", `有效候选 (${(activeProject.counts.total - activeProject.counts.rejected).toLocaleString()})`],
    ["sop_only", `采购严选 (${sopCount})`],
    ["verified", `已登/已核 (${activeProject.counts.verified})`],
    ["big_scale", `大盘吞吐 (${bigScaleCount})`],
    ["gate2", `试充 (${activeProject.counts.gate2Approved})`],
    ["online", `已上线 (${activeProject.counts.primary + activeProject.counts.backup})`],
    ["rejected", `淘汰 (${activeProject.counts.rejected})`],
    ["all", `全部 (${activeProject.counts.total.toLocaleString()})`],
  ];

  return (
    <div className="space-y-2 border-b border-slate-200 py-2.5 dark:border-slate-800">
      {/* Stage Pills + Batch Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {stageTabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onStageFilterChange(id)}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                stageFilter === id
                  ? "bg-blue-600 text-white"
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
            onClick={onOpenMultiWorkspace}
            disabled={
              selectedCount === 0 &&
              filteredRows.filter((x) => x.stage !== "trap_rejected").length === 0
            }
            className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-40"
          >
            <Grid2x2 className="h-3.5 w-3.5" />
            {selectedCount > 0 ? `站内同屏 (${Math.min(6, selectedCount)}家)` : "前4家4窗同屏"}
          </button>
          <button
            type="button"
            onClick={onNewManualDecision}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
          >
            <Plus className="h-3.5 w-3.5" />
            录入
          </button>
          <button
            type="button"
            disabled={selectedCount === 0 || batchPending}
            onClick={onBatchPilot}
            className="rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-40 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
          >
            试充 ({selectedCount})
          </button>
          <button
            type="button"
            disabled={selectedCount === 0 || batchPending}
            onClick={onBatchReject}
            className="rounded-lg border border-rose-200 bg-white px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-40 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300"
          >
            淘汰
          </button>
          <button
            type="button"
            onClick={onExportGate2Yaml}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
          >
            <Download className="h-3 w-3" />
            导出配置
          </button>
          <button
            type="button"
            disabled={selectedCount === 0}
            onClick={onExportInquiries}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900"
          >
            询价 ({selectedCount})
          </button>
          <button
            type="button"
            onClick={onExportCsv}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
          >
            对账CSV
          </button>
        </div>
      </div>

      {/* Search, Structured Rate/Verdict Filters & Sort Controls */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜域名 / 站名 / 分组 / 渠道号 / 备注..."
            className="w-56 rounded-lg border border-slate-200 bg-white py-1 pr-3 pl-8 text-xs dark:border-slate-700 dark:bg-slate-900"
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
              onClick={() => onKindFilterChange(k)}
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

        <select
          aria-label="按汇率核验等级筛选"
          value={rateFilter}
          onChange={(e) => onRateFilterChange(e.target.value as RateFilterValue)}
          className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          {RATE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          aria-pressed={contactOnly}
          onClick={() => onContactOnlyChange(!contactOnly)}
          className={`rounded-lg border px-2 py-1 text-[11px] font-medium ${
            contactOnly
              ? "border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
              : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          }`}
        >
          有商务联系
        </button>

        {peak98Count > 0 && (
          <button
            type="button"
            aria-pressed={peak98Only}
            onClick={() => onPeak98OnlyChange(!peak98Only)}
            className={`rounded-lg border px-2 py-1 text-[11px] font-medium tabular-nums ${
              peak98Only
                ? "border-emerald-500 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            }`}
          >
            晚高峰 ≥98% ({peak98Count})
          </button>
        )}

        <select
          aria-label="排序方式"
          value={sortBy}
          onChange={(e) => onSortByChange(e.target.value as ProcurementSortKey)}
          className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          <option value="enterprise">排序：服务端核验达标优先</option>
          <option value="capacity">排序：限价内 + 吞吐优先</option>
          <option value="tpm">排序：实测并发 / TPM 最高</option>
          <option value="traffic">排序：站点流量体量最大</option>
          <option value="score">排序：综合推荐分</option>
          <option value="price">排序：核定单价（低→高）</option>
          <option value="sr24h">排序：24h成功率（高→低）</option>
          <option value="default">排序：默认阶段+严选</option>
        </select>

        <select
          aria-label="每页条数"
          value={pageSize}
          onChange={(e) => onPageSizeChange(Number(e.target.value) as 20 | 50 | 100)}
          className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
        >
          <option value={20}>20条/页</option>
          <option value={50}>50条/页</option>
          <option value={100}>100条/页</option>
        </select>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={onResetFilters}
            className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <RotateCcw className="h-3 w-3" />
            重置筛选
          </button>
        )}
      </div>
    </div>
  );
}
