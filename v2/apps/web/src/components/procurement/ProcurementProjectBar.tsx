import {
  Edit3,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import type {
  DomainVerdict,
  ProcurementCategory,
  ProcurementProjectSummary,
} from "../../lib/api";
import { DOMAIN_VERDICT_META } from "../../lib/procurementFramework";
import type { AdminE2eeSummary, E2eeSitePayload } from "../../lib/e2eeCloudVault";
import { CATEGORY_LABELS, type VerdictFilterValue } from "./ProcurementTypes";

interface Props {
  projects: ProcurementProjectSummary[];
  visibleProjects: ProcurementProjectSummary[];
  activeProject: ProcurementProjectSummary | null;
  catFilter: ProcurementCategory | "all";
  onCatFilterChange: (cat: ProcurementCategory | "all") => void;
  projectSearch: string;
  onProjectSearchChange: (q: string) => void;
  onSelectProject: (projectId: string) => void;
  onCreateProject: () => void;
  onEditProject: (proj: ProcurementProjectSummary) => void;
  onOpenAssistedQueue: () => void;
  onOpenImportAccounts: () => void;
  onUploadE2eeFile: (items: E2eeSitePayload[]) => Promise<void>;
  onUploadError: (msg: string) => void;
  e2eeSummary: AdminE2eeSummary | null;
  e2eeUploading: { done: number; total: number; written: number } | null;
  isLoading: boolean;
  isFetching: boolean;
  onRefresh: () => void;
  volumeOverride: string;
  onVolumeOverrideChange: (val: string) => void;
  domainCounts: Record<DomainVerdict, number>;
  verdictFilter: VerdictFilterValue;
  onVerdictFilterChange: (next: VerdictFilterValue) => void;
}

const VERDICT_ORDER: DomainVerdict[] = [
  "enterprise_ready",
  "partial_verified",
  "unprobed",
  "avoid",
];

export function ProcurementProjectBar({
  projects,
  visibleProjects,
  activeProject,
  catFilter,
  onCatFilterChange,
  projectSearch,
  onProjectSearchChange,
  onSelectProject,
  onCreateProject,
  onEditProject,
  onOpenAssistedQueue,
  onOpenImportAccounts,
  onUploadE2eeFile,
  onUploadError,
  e2eeSummary,
  e2eeUploading,
  isLoading,
  isFetching,
  onRefresh,
  volumeOverride,
  onVolumeOverrideChange,
  domainCounts,
  verdictFilter,
  onVerdictFilterChange,
}: Props) {
  return (
    <div className="divide-y divide-slate-200 border-b border-slate-200 dark:divide-slate-800 dark:border-slate-800">
      {/* Row 1: Category Tabs & Primary Admin Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 py-2.5">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
          {(["all", "image", "video", "text"] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => onCatFilterChange(cat)}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                catFilter === cat
                  ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-900 dark:text-blue-400"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
              }`}
            >
              {CATEGORY_LABELS[cat]}
              <span className="ml-1.5 font-mono text-[11px] opacity-75 tnum">
                {cat === "all"
                  ? projects.length
                  : projects.filter((p) => p.category === cat).length}
              </span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              value={projectSearch}
              onChange={(e) => onProjectSearchChange(e.target.value)}
              placeholder="筛选立项 (claude / deepseek / wan)..."
              className="w-48 rounded-lg border border-slate-200 bg-white py-1 pr-2.5 pl-8 text-xs focus:border-blue-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <button
            type="button"
            onClick={onCreateProject}
            className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700"
          >
            <Plus className="h-3.5 w-3.5" />
            新建采购立项
          </button>
          <button
            type="button"
            onClick={onOpenAssistedQueue}
            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1.5 text-xs font-semibold text-blue-700 transition-colors hover:bg-blue-100/80 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
          >
            <Sparkles className="h-3.5 w-3.5" />
            半自动开户队列
          </button>
          <label
            className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
              e2eeUploading
                ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200"
                : e2eeSummary && e2eeSummary.total > 0
                  ? "border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-200"
                  : "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-200"
            }`}
            title="在浏览器本地加密后批量同步到云端，服务器零明文"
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
                  const items = Array.isArray(parsed)
                    ? parsed
                    : Array.isArray(parsed?.items)
                      ? parsed.items
                      : [];
                  if (items.length === 0) {
                    onUploadError("文件里未找到有效的站点账号数组");
                    return;
                  }
                  await onUploadE2eeFile(items);
                } catch (err: unknown) {
                  onUploadError(err instanceof Error ? err.message : "解析或加密上传失败");
                }
              }}
            />
            <KeyRound className="h-3.5 w-3.5" />
            {e2eeUploading
              ? `加密同步 ${e2eeUploading.done}/${e2eeUploading.total}...`
              : e2eeSummary && e2eeSummary.total > 0
                ? `云端加密库 ${e2eeSummary.total.toLocaleString()}站`
                : "同步加密采购库"}
          </label>
          <button
            type="button"
            onClick={onOpenImportAccounts}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-blue-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <KeyRound className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            导入已有账号
          </button>
          {activeProject && (
            <button
              type="button"
              onClick={() => onEditProject(activeProject)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Edit3 className="h-3.5 w-3.5 text-slate-500" />
              维护参数
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={isFetching}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
            刷新
          </button>
        </div>
      </div>

      {/* Row 2: Flat Hairline Project Selector Grid */}
      {isLoading ? (
        <div className="py-6 text-center text-xs text-slate-500">正在加载采购立项与候选池...</div>
      ) : (
        <div className="grid max-h-[250px] grid-cols-1 gap-px overflow-y-auto bg-slate-200/80 md:grid-cols-2 xl:grid-cols-4 dark:bg-slate-800">
          {visibleProjects.map((p) => {
            const isSel = activeProject?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onSelectProject(p.id)}
                className={`px-3 py-2.5 text-left transition-colors ${
                  isSel
                    ? "bg-blue-50/70 dark:bg-blue-950/35"
                    : "bg-white hover:bg-slate-50 dark:bg-slate-900 dark:hover:bg-slate-800/50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                    {p.category === "image" ? "图片" : p.category === "video" ? "视频" : "文本"} · {p.modelSlug}
                  </span>
                  {(p.counts.primary > 0 || p.counts.backup > 0) && (
                    <span className="shrink-0 rounded bg-emerald-600 px-1.5 py-px text-[10px] font-semibold text-white">
                      {p.counts.primary}主/{p.counts.backup}备
                    </span>
                  )}
                </div>
                <div
                  className={`mt-1 line-clamp-1 text-[13px] font-bold ${
                    isSel ? "text-blue-700 dark:text-blue-300" : "text-slate-900 dark:text-slate-100"
                  }`}
                >
                  {p.title}
                </div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-1 text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                  <span>
                    {p.lowestUnitCny != null ? (
                      <>
                        最低 <strong className="text-blue-600 dark:text-blue-400">¥{p.lowestUnitCny}</strong>{" "}
                        {p.unitLabel}
                      </>
                    ) : p.category === "text" && p.lowestCallUnitCny != null ? (
                      <>
                        按次 <strong className="text-amber-600 dark:text-amber-400">¥{p.lowestCallUnitCny}</strong>/次
                      </>
                    ) : (
                      "最低待核"
                    )}
                  </span>
                  <span>
                    全库 {Math.max(p.counts.total, p.activeStationsCount).toLocaleString()} · 已登 {p.counts.verified}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Row 3: Active Project Header, Inquiry Volume & Single-Truth Verdict Strip */}
      {activeProject && (
        <div className="space-y-2.5 py-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-slate-900 dark:text-white">{activeProject.title}</h2>
                <a
                  href={`/model/${encodeURIComponent(activeProject.modelSlug)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  公开比价页 <ExternalLink className="h-3 w-3" />
                </a>
                <span className="text-xs text-slate-500 dark:text-slate-400 tnum">
                  候选 {activeProject.counts.total.toLocaleString()} 站 · 批次 {activeProject.runId}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                <span className="font-semibold">现网状态：</span>
                {activeProject.agentiedStatus}
                {activeProject.retailPriceNote ? ` · ${activeProject.retailPriceNote}` : ""}
                {activeProject.notes ? ` · ${activeProject.notes}` : ""}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
              <label className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
                预计采购量：
                <input
                  type="number"
                  min="0"
                  value={volumeOverride}
                  onChange={(e) => onVolumeOverrideChange(e.target.value)}
                  className="w-24 rounded-md border border-slate-300 bg-white px-2 py-1 tabular-nums dark:border-slate-700 dark:bg-slate-900"
                />
                <span className="text-slate-400">{activeProject.unitLabel.replace("元/", "")}</span>
              </label>
              {activeProject.category === "text" && activeProject.officialInputCny != null ? (
                <span className="text-slate-600 dark:text-slate-300">
                  官价基准：
                  <strong className="text-slate-900 dark:text-white">
                    入 ¥{Number(activeProject.officialInputCny.toFixed(2))} / 出 ¥
                    {Number((activeProject.officialOutputCny ?? activeProject.officialInputCny).toFixed(2))}
                  </strong>
                  /M
                </span>
              ) : activeProject.officialCallCny != null ? (
                <span className="text-slate-600 dark:text-slate-300">
                  官价基准：<strong className="text-slate-900 dark:text-white">¥{activeProject.officialCallCny}</strong>
                </span>
              ) : null}
              {activeProject.category === "text" && activeProject.maxInputCny != null ? (
                <span className="text-slate-600 dark:text-slate-300">
                  进货限价：<strong>≤ ¥{activeProject.maxInputCny}/{activeProject.maxOutputCny ?? "?"}</strong>/M
                </span>
              ) : activeProject.category !== "text" && activeProject.maxCallCny != null ? (
                <span className="text-slate-600 dark:text-slate-300">
                  进货限价：<strong>≤ ¥{activeProject.maxCallCny}</strong>
                </span>
              ) : null}
            </div>
          </div>

          {/* Single-Truth Server Verdict Summary Strip */}
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5 text-xs tabular-nums dark:border-slate-800">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">服务端核验汇总：</span>
            {VERDICT_ORDER.map((verdict) => {
              const meta = DOMAIN_VERDICT_META[verdict];
              const count = domainCounts[verdict] ?? 0;
              const active = verdictFilter === verdict;
              return (
                <button
                  key={verdict}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onVerdictFilterChange(active ? "all" : verdict)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                    active
                      ? meta.activeCls
                      : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  }`}
                >
                  <span>{meta.label}</span>
                  <span className="font-mono">{count.toLocaleString()}</span>
                </button>
              );
            })}
            {verdictFilter !== "all" && (
              <button
                type="button"
                onClick={() => onVerdictFilterChange("all")}
                className="text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                查看全部
              </button>
            )}
          </div>

          {/* Collapsible Traps Notice (Flat Hairline) */}
          {activeProject.traps && activeProject.traps.length > 0 && (
            <details className="border-t border-rose-200/80 pt-2 text-xs dark:border-rose-900/60">
              <summary className="cursor-pointer font-semibold text-rose-700 dark:text-rose-300">
                <ShieldAlert className="mr-1 inline h-3.5 w-3.5" />
                已拦截价格或目录风险（{activeProject.traps.length} 项）
              </summary>
              <div className="mt-2 divide-y divide-rose-100 border-t border-rose-100 dark:divide-rose-900/40 dark:border-rose-900/40">
                {activeProject.traps.map((t) => (
                  <div key={t.domain} className="py-1.5">
                    <span className="font-bold text-slate-900 dark:text-white">{t.domain}</span>
                    <span className="mx-1.5 text-slate-400">·</span>
                    <span>表面：{t.surfaceQuote}</span>
                    <span className="mx-1.5 text-slate-400">·</span>
                    <span className="text-slate-600 dark:text-slate-300">{t.realFinding}</span>
                    <span className="ml-2 font-semibold text-rose-600 dark:text-rose-400">{t.action}</span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
