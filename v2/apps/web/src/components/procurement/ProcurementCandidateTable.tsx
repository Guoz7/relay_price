import { Fragment } from "react";
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  Eye,
  Grid2x2,
  MonitorUp,
} from "lucide-react";
import type { ProcurementProjectSummary } from "../../lib/api";
import {
  DOMAIN_VERDICT_META,
  RATE_GRADE_META,
  formatReasonCodes,
  formatVetoScope,
  getCandidateRowKey,
  getServerEvaluation,
} from "../../lib/procurementFramework";
import { getUnifiedRating } from "../StationIdentity";
import { AuthenticityShieldPill, resolveAuthenticityShield } from "../StabilityMeter";
import { ProcurementDimensionPanel } from "./ProcurementDimensionPanel";
import {
  STAGE_META,
  buildInquiryDraft,
  extractDirectContacts,
  formatOnboardingGateZh,
  formatReqVol,
  formatTokenVol,
  formatTopRank,
  formatTpm,
  formatTrafficTier,
  summarizeProcurementNote,
  type ProcurementCandidateRowWithEnterprise,
} from "./ProcurementTypes";

interface Props {
  project: ProcurementProjectSummary;
  rows: ProcurementCandidateRowWithEnterprise[];
  page: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
  selectedKeys: string[];
  onToggleSelectKey: (key: string) => void;
  onToggleSelectPage: (pageKeys: string[], checked: boolean) => void;
  expandedKey: string | null;
  onToggleExpandKey: (key: string) => void;
  copyState: Record<string, "ok" | "err">;
  onCopy: (key: string, text: string) => void;
  simVolume: number;
  onOpenMiniBrowser: (domain: string) => void;
  onEditDecision: (row: ProcurementCandidateRowWithEnterprise) => void;
  onInspectRow: (row: ProcurementCandidateRowWithEnterprise) => void;
  onOpenLoggedInBrowser: (row: ProcurementCandidateRowWithEnterprise) => void;
}

export function ProcurementCandidateTable({
  project,
  rows,
  page,
  pageSize,
  onPageChange,
  selectedKeys,
  onToggleSelectKey,
  onToggleSelectPage,
  expandedKey,
  onToggleExpandKey,
  copyState,
  onCopy,
  simVolume,
  onOpenMiniBrowser,
  onEditDecision,
  onInspectRow,
  onOpenLoggedInBrowser,
}: Props) {
  const isTextProject = project.category === "text";
  const callUnitLabel = isTextProject ? "元/次" : project.unitLabel;
  const pageRows = rows.slice(page * pageSize, page * pageSize + pageSize);
  const pageKeys = pageRows.map((r) => getCandidateRowKey(project.id, r));
  const allPageSelected =
    pageKeys.length > 0 && pageKeys.every((key) => selectedKeys.includes(key));
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));

  return (
    <div className="space-y-2.5">
      <div className="overflow-x-auto border-b border-slate-200 dark:border-slate-800">
        <table className="w-full min-w-[980px] text-left text-xs leading-5 [&_td]:px-3 [&_td]:py-2.5 [&_th]:px-3 [&_th]:py-2">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[11.5px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-300">
              <th className="w-8">
                <input
                  type="checkbox"
                  aria-label="全选当前页候选项"
                  checked={allPageSelected}
                  onChange={(e) => onToggleSelectPage(pageKeys, e.target.checked)}
                />
              </th>
              <th className="w-[210px]">站点身份 · 阶段</th>
              <th className="w-[225px]">实付报价</th>
              <th className="w-[185px]">汇率 · 起充 &amp; 账号</th>
              <th>服务端 6 维核验 · 承压 &amp; 直连</th>
              <th className="w-[235px] text-right">操作 · 备注</th>
            </tr>
          </thead>
          <tbody>
            {pageRows.map((r) => {
              const rowKey = getCandidateRowKey(project.id, r);
              const evalData = getServerEvaluation(r);
              const verdictMeta = DOMAIN_VERDICT_META[evalData.verdict];
              const rateMeta = RATE_GRADE_META[evalData.rateGradeCode];
              const vetoScopeText = formatVetoScope(evalData.vetoScope);
              const topReasons = formatReasonCodes(evalData.reasonCodes);
              const stMeta = STAGE_META[r.stage] || STAGE_META.shortlisted;
              const rating = getUnifiedRating(r.score, r.verifLevel || "L0", r.grade || undefined);
              const shieldState = resolveAuthenticityShield({
                verifLevel: r.verifLevel || "L0",
                modelSlug: project.modelSlug,
              });
              const isSelected = selectedKeys.includes(rowKey);
              const isExpanded = expandedKey === rowKey;
              const shortNote = summarizeProcurementNote(r.adminNote || "");
              const ent = r.enterprise ?? null;
              const directContacts = extractDirectContacts(ent?.contacts);
              const rowContactChips = directContacts.filter((c) => c.kind !== "docs").slice(0, 2);
              const hiddenContactsCount = Math.max(0, directContacts.length - rowContactChips.length);
              const trafficTierLabel = formatTrafficTier(ent?.traffic?.tier, ent?.traffic?.label);
              const topRankLabel = formatTopRank(ent?.traffic?.rank ?? r.trafficRank);
              const peakRate = ent?.stability?.peakRate ?? null;
              const tpmText = formatTpm(ent?.stress?.measuredTpm);
              const mPerf = r.publicTelemetry?.modelPerf24h;
              const dailyAvg = r.publicTelemetry?.dailyAvgTokens;
              const inquiryCopyKey = `${rowKey}:inquiry`;
              const inquiryCopyStatus = copyState[inquiryCopyKey];

              return (
                <Fragment key={rowKey}>
                  <tr
                    className={`border-t border-slate-100 align-top transition-colors hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/30 ${
                      r.stage === "trap_rejected" ? "bg-rose-50/25 opacity-60 dark:bg-rose-950/15" : ""
                    } ${isExpanded ? "bg-blue-50/25 dark:bg-blue-950/15" : ""}`}
                  >
                    <td className="pt-3">
                      <input
                        type="checkbox"
                        aria-label={`选择 ${r.domain}`}
                        checked={isSelected}
                        onChange={() => onToggleSelectKey(rowKey)}
                      />
                    </td>

                    {/* Col 1: Identity & Stage */}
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
                          className={`rounded px-1 py-px text-[10px] font-semibold tabular-nums ${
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
                        <span
                          className={`inline-flex items-center rounded px-1.5 py-px font-semibold ring-1 ${stMeta.badgeCls}`}
                        >
                          {stMeta.label}
                        </span>
                        <AuthenticityShieldPill state={shieldState} />
                        {r.isManualEntry && <span className="text-slate-400">手录</span>}
                      </div>
                    </td>

                    {/* Col 2: Price & Budget Cap */}
                    <td className="tabular-nums">
                      <div className="flex flex-wrap items-baseline gap-1.5">
                        <span
                          className={`rounded px-1 py-px text-[10px] font-bold ${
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
                        {r.kind === "call" && isTextProject ? (
                          <span className="text-[10.5px] text-amber-700 dark:text-amber-300">按次另算</span>
                        ) : r.kind === "token" && !isTextProject ? (
                          <span className="text-[10.5px] text-amber-700 dark:text-amber-300">按量另算</span>
                        ) : null}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                        <code
                          className="max-w-[100px] truncate rounded bg-slate-100 px-1 text-[10.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          title={r.group}
                        >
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
                                : r.discountPct <= -200
                                  ? "text-rose-700 dark:text-rose-300"
                                  : "text-amber-700 dark:text-amber-300"
                            }`}
                          >
                            {r.discountPct >= 0
                              ? `省${r.discountPct}%`
                              : r.discountPct <= -200
                                ? `${Number(((100 - r.discountPct) / 100).toFixed(1))}×官价`
                                : `高${Math.abs(r.discountPct)}%`}
                          </span>
                        )}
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
                              对账
                              {r.billVerdict === "PASS"
                                ? "一致"
                                : r.billVerdict === "CONDITIONAL"
                                  ? "有条件"
                                  : "异常"}
                              {r.billDriftPct != null ? `(${r.billDriftPct}%)` : ""}
                            </span>
                          )}
                        </div>
                      )}
                    </td>

                    {/* Col 3: FX Rate (Single Truth from ServerDomainEvaluation) & Account */}
                    <td className="tabular-nums">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">
                          {r.walletRate != null ? `¥${r.walletRate}=$1` : "汇率待核"}
                        </span>
                        <span className={`text-[10.5px] font-medium ${rateMeta.toneCls}`}>
                          {evalData.rateTrustLabel || rateMeta.shortLabel}
                        </span>
                        {r.minTopupCny != null && (
                          <span className="text-[11px] text-slate-600 dark:text-slate-300">
                            · ¥{r.minTopupCny}起充
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {r.payMethods && r.payMethods !== "支付待核" && (
                          <>
                            <span className="max-w-[100px] truncate" title={r.payMethods}>
                              {r.payMethods}
                            </span>
                            <span>·</span>
                          </>
                        )}
                        <span
                          className={
                            r.testKeyReady ? "font-medium text-emerald-700 dark:text-emerald-300" : ""
                          }
                        >
                          {r.testKeyReady
                            ? `有Key(${r.testKeyGroup || "default"})`
                            : formatOnboardingGateZh(r.onboardingGate) || "邮箱验证"}
                        </span>
                        {r.shotsCaptured > 0 && <span>· {r.shotsCaptured}图</span>}
                      </div>
                    </td>

                    {/* Col 4: Single-Truth Server Verdict + Passed Count + Telemetry + Direct Contacts */}
                    <td className="min-w-[280px] tabular-nums">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center rounded px-1.5 py-px text-[10.5px] font-semibold ${verdictMeta.badgeCls}`}
                          title={topReasons.join(" · ") || verdictMeta.label}
                        >
                          {verdictMeta.label} {evalData.passedCount}/{evalData.totalDims}
                        </span>
                        {evalData.vetoApplied && (
                          <span className="rounded bg-rose-50 px-1.5 py-px text-[10.5px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                            {vetoScopeText || "风控否决"}
                          </span>
                        )}
                        {trafficTierLabel && (
                          <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-px text-[10.5px] text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                            {trafficTierLabel}
                          </span>
                        )}
                        {topRankLabel && (
                          <span className="text-[11px] text-slate-600 dark:text-slate-300">{topRankLabel}</span>
                        )}
                        {peakRate != null && (
                          <span
                            className={`rounded px-1.5 py-px text-[10.5px] font-semibold ${
                              peakRate >= 98
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : peakRate < 90
                                  ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                                  : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            }`}
                          >
                            晚高峰 {peakRate}%
                          </span>
                        )}
                        {mPerf && (
                          <span className="text-[10.5px] font-medium text-slate-600 dark:text-slate-300">
                            24h {mPerf.sr}%
                            {mPerf.reqs ? `·${formatReqVol(mPerf.reqs).replace("次/天", "次")}` : ""}
                          </span>
                        )}
                      </div>

                      {/* Line 2: Server Reason Highlights & Factual Throughput */}
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {topReasons.length > 0 && (
                          <span
                            className={`max-w-[260px] truncate ${
                              evalData.verdict === "avoid"
                                ? "font-medium text-rose-600 dark:text-rose-400"
                                : "text-slate-600 dark:text-slate-300"
                            }`}
                            title={topReasons.join(" · ")}
                          >
                            {topReasons.slice(0, 2).join(" · ")}
                          </span>
                        )}
                        {ent?.stress?.maxConcurrencyPassed != null && ent.stress.maxConcurrencyPassed > 0 && (
                          <span className="text-slate-700 dark:text-slate-200">
                            {ent.stress.maxConcurrencyPassed}路并发
                          </span>
                        )}
                        {tpmText && <span className="text-slate-700 dark:text-slate-200">{tpmText}</span>}
                        {!trafficTierLabel && dailyAvg != null && dailyAvg > 0 && (
                          <span>日{formatTokenVol(dailyAvg)}</span>
                        )}
                        {r.uptime30d != null && <span>30天 {r.uptime30d}%</span>}
                      </div>

                      {/* Line 3: Direct Contacts */}
                      {(rowContactChips.length > 0 || r.contact) && (
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                          {rowContactChips.length > 0 ? (
                            <>
                              {rowContactChips.map((item) => {
                                const cKey = `${rowKey}:row:${item.id}`;
                                const cStatus = copyState[cKey];
                                if (item.kind === "shop" || item.kind === "support") {
                                  return (
                                    <a
                                      key={item.id}
                                      href={item.href}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="font-medium text-blue-700 hover:underline dark:text-blue-300"
                                    >
                                      {item.label} ↗
                                    </a>
                                  );
                                }
                                return (
                                  <span
                                    key={item.id}
                                    className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-200"
                                  >
                                    <span className="text-slate-400">{item.label}:</span>
                                    <code className="max-w-[100px] truncate font-mono" title={item.value}>
                                      {item.value}
                                    </code>
                                    <button
                                      type="button"
                                      onClick={() => onCopy(cKey, item.copyValue ?? item.value)}
                                      className={`font-medium hover:underline ${
                                        cStatus === "ok"
                                          ? "text-emerald-600 dark:text-emerald-400"
                                          : cStatus === "err"
                                            ? "text-rose-600 dark:text-rose-400"
                                            : "text-blue-600 dark:text-blue-400"
                                      }`}
                                    >
                                      {cStatus === "ok" ? "已复制" : cStatus === "err" ? "复制失败" : "复制"}
                                    </button>
                                  </span>
                                );
                              })}
                              {hiddenContactsCount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => onToggleExpandKey(rowKey)}
                                  className="font-medium text-slate-500 hover:text-blue-600"
                                >
                                  +{hiddenContactsCount}
                                </button>
                              )}
                            </>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300">
                              <span className="max-w-[170px] truncate" title={r.contact}>
                                {r.contact}
                              </span>
                              <button
                                type="button"
                                onClick={() => onCopy(`${rowKey}:legacy-contact`, r.contact)}
                                className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                              >
                                {copyState[`${rowKey}:legacy-contact`] === "ok"
                                  ? "已复制"
                                  : copyState[`${rowKey}:legacy-contact`] === "err"
                                    ? "复制失败"
                                    : "复制"}
                              </button>
                            </span>
                          )}
                        </div>
                      )}
                    </td>

                    {/* Col 5: Actions */}
                    <td className="text-right">
                      <div className="flex flex-col items-end gap-1.5">
                        <div className="flex flex-nowrap items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => onOpenMiniBrowser(r.domain)}
                            className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-blue-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
                          >
                            <Grid2x2 className="h-3 w-3" />
                            站内开窗
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleSelectKey(rowKey)}
                            className={`whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                              isSelected
                                ? "border-teal-600 bg-teal-600 text-white"
                                : "border-teal-200 bg-teal-50/80 text-teal-700 hover:bg-teal-100 dark:border-teal-800 dark:bg-teal-950/60 dark:text-teal-300"
                            }`}
                          >
                            {isSelected ? "✓ 同屏" : "+同屏"}
                          </button>
                          <button
                            type="button"
                            onClick={() => onEditDecision(r)}
                            className="inline-flex items-center gap-0.5 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                          >
                            <Edit3 className="h-3 w-3" />
                            核价
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleExpandKey(rowKey)}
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
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-2.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <button
                            type="button"
                            onClick={() => onInspectRow(r)}
                            className={`inline-flex items-center gap-1 whitespace-nowrap font-medium ${
                              r.loggedIn || evalData.loggedInVerified
                                ? "text-emerald-700 hover:underline dark:text-emerald-300"
                                : "hover:text-blue-600 dark:hover:text-blue-400"
                            }`}
                          >
                            <Eye className="h-3 w-3" />
                            {r.loggedIn || evalData.loggedInVerified ? "看后台" : "登录看"}
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenLoggedInBrowser(r)}
                            className="inline-flex items-center gap-0.5 whitespace-nowrap font-medium hover:text-blue-600 dark:hover:text-blue-400"
                          >
                            <MonitorUp className="h-3 w-3" />
                            弹窗
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onCopy(inquiryCopyKey, buildInquiryDraft(project, r, simVolume || 10000))
                            }
                            className={`inline-flex items-center gap-0.5 whitespace-nowrap font-medium ${
                              inquiryCopyStatus === "ok"
                                ? "text-emerald-600 dark:text-emerald-400"
                                : inquiryCopyStatus === "err"
                                  ? "text-rose-600 dark:text-rose-400"
                                  : "hover:text-blue-600 dark:hover:text-blue-400"
                            }`}
                          >
                            <Copy className="h-3 w-3" />
                            {inquiryCopyStatus === "ok"
                              ? "已复制"
                              : inquiryCopyStatus === "err"
                                ? "失败"
                                : "询价"}
                          </button>
                        </div>

                        {shortNote && (r.hasOverride || shortNote.startsWith("⚠")) && (
                          <button
                            type="button"
                            onClick={() => onToggleExpandKey(rowKey)}
                            className="max-w-[220px] truncate text-right text-[10.5px] text-slate-400 hover:underline dark:text-slate-500"
                            title={r.adminNote || shortNote}
                          >
                            {shortNote}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>

                  {isExpanded && (
                    <ProcurementDimensionPanel row={r} copyState={copyState} onCopy={onCopy} />
                  )}
                </Fragment>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-400">
                  当前筛选条件下暂无候选供应商，可调整筛选或点击上方「录入」。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {rows.length > pageSize && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="tabular-nums text-slate-600 dark:text-slate-300">
            共 <b>{rows.length.toLocaleString()}</b> 条 · 第 {page + 1} / {totalPages} 页
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page === 0}
              onClick={() => onPageChange(0)}
              className="rounded-md border border-slate-200 px-2.5 py-1 disabled:opacity-40 dark:border-slate-700"
            >
              首页
            </button>
            <button
              type="button"
              disabled={page === 0}
              onClick={() => onPageChange(page - 1)}
              className="rounded-md border border-slate-200 px-2.5 py-1 disabled:opacity-40 dark:border-slate-700"
            >
              上一页
            </button>
            <button
              type="button"
              disabled={(page + 1) * pageSize >= rows.length}
              onClick={() => onPageChange(page + 1)}
              className="rounded-md border border-slate-200 px-2.5 py-1 disabled:opacity-40 dark:border-slate-700"
            >
              下一页
            </button>
            <button
              type="button"
              disabled={(page + 1) * pageSize >= rows.length}
              onClick={() => onPageChange(totalPages - 1)}
              className="rounded-md border border-slate-200 px-2.5 py-1 disabled:opacity-40 dark:border-slate-700"
            >
              末页
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
