import {
  DOMAIN_CATEGORY_LABEL,
  DOMAIN_DIM_STATUS_META,
  DOMAIN_VERDICT_META,
  RATE_GRADE_META,
  formatReasonCodes,
  formatVetoScope,
  getServerEvaluation,
} from "../../lib/procurementFramework";
import {
  extractDirectContacts,
  formatTokenVol,
  type ProcurementCandidateRowWithEnterprise,
} from "./ProcurementTypes";

interface Props {
  row: ProcurementCandidateRowWithEnterprise;
  copyState: Record<string, "ok" | "err">;
  onCopy: (key: string, text: string) => void;
}

export function ProcurementDimensionPanel({ row, copyState, onCopy }: Props) {
  const evalData = getServerEvaluation(row);
  const verdictMeta = DOMAIN_VERDICT_META[evalData.verdict];
  const rateMeta = RATE_GRADE_META[evalData.rateGradeCode];
  const vetoScopeText = formatVetoScope(evalData.vetoScope);
  const topReasons = formatReasonCodes(evalData.reasonCodes);
  const missingItems = formatReasonCodes(evalData.missingRequired);
  const directContacts = extractDirectContacts(row.enterprise?.contacts);
  const mPerf = row.publicTelemetry?.modelPerf24h;

  return (
    <tr className="border-t border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/60">
      <td colSpan={6} className="px-4 py-3 text-[11.5px] text-slate-600 dark:text-slate-300">
        <div className="divide-y divide-slate-200 border-y border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
          {/* Header Strip: Server Evaluation Summary */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-slate-900 dark:text-white">
                {DOMAIN_CATEGORY_LABEL[evalData.category]} · 6 维核验结论
              </span>
              <span
                className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${verdictMeta.badgeCls}`}
              >
                {verdictMeta.label} {evalData.passedCount}/{evalData.totalDims}
              </span>
              {evalData.vetoApplied && (
                <span className="inline-flex items-center rounded bg-rose-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-700 dark:bg-rose-950/70 dark:text-rose-300">
                  已触发一票否决{vetoScopeText ? ` · ${vetoScopeText}` : ""}
                </span>
              )}
              <span className={`text-[11px] font-medium ${rateMeta.toneCls}`}>
                汇率核验：{evalData.rateTrustLabel || rateMeta.label}
              </span>
              {evalData.loggedInVerified && (
                <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                  已登录核实
                </span>
              )}
            </div>
            {evalData.evaluatedAt && (
              <span className="text-[10.5px] text-slate-400 tabular-nums">
                评估时间 {evalData.evaluatedAt.slice(0, 16).replace("T", " ")}
              </span>
            )}
          </div>

          {/* Reasons & Missing Required Strip */}
          {(topReasons.length > 0 || missingItems.length > 0) && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3.5 py-2 text-[11px]">
              {topReasons.length > 0 && (
                <span>
                  <span className="font-semibold text-slate-700 dark:text-slate-200">判定依据：</span>
                  {topReasons.join(" · ")}
                </span>
              )}
              {missingItems.length > 0 && (
                <span className="text-amber-700 dark:text-amber-300">
                  <span className="font-semibold">待补齐项：</span>
                  {missingItems.join(" · ")}
                </span>
              )}
            </div>
          )}

          {/* 6-Dimension Hairline Matrix (Strictly from ServerDomainEvaluation.dimensions) */}
          {evalData.dimensions.length > 0 ? (
            <div className="grid grid-cols-1 gap-px bg-slate-200/80 md:grid-cols-2 lg:grid-cols-3 dark:bg-slate-800">
              {evalData.dimensions.map((dim) => {
                const stMeta = DOMAIN_DIM_STATUS_META[dim.status];
                const dimReasons = formatReasonCodes(dim.reasonCodes);
                return (
                  <div key={dim.key} className="bg-white px-3.5 py-2.5 dark:bg-slate-900">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11.5px] font-bold text-slate-800 dark:text-slate-100">
                        {dim.label}
                      </span>
                      <span className={`inline-flex items-center gap-1 text-[10.5px] ${stMeta.toneCls}`}>
                        <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${stMeta.dotCls}`} />
                        {stMeta.label}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                      {dim.summary || "暂无摘要"}
                    </p>
                    {dimReasons.length > 0 && (
                      <p className="mt-1 text-[10.5px] text-slate-400 dark:text-slate-500">
                        {dimReasons.join(" · ")}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="px-3.5 py-3 text-[11px] text-slate-500 dark:text-slate-400">
              尚未返回服务端 6 维核验明细，当前记录按「待核验」展示，不做前端推测评分。
            </div>
          )}

          {/* Direct Contacts & Operational Notes Strip */}
          {(directContacts.length > 0 ||
            row.contact ||
            row.adminNote ||
            (row.verifiedNote && row.verifiedNote !== row.adminNote) ||
            row.publicTelemetry?.modelWeekTokens != null ||
            mPerf?.tps != null ||
            (mPerf?.recentBars && mPerf.recentBars.length > 0)) && (
            <div className="space-y-2 px-3.5 py-2.5 text-[11px]">
              {(directContacts.length > 0 || row.contact) && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">商务直连：</span>
                  {directContacts.length > 0 ? (
                    directContacts.map((item) => {
                      const dKey = `${row.domain}:dossier:${item.id}`;
                      const dStatus = copyState[dKey];
                      return (
                        <span
                          key={item.id}
                          className="inline-flex items-center gap-1.5 border-r border-slate-200 pr-2 last:border-r-0 dark:border-slate-800"
                        >
                          <span className="text-slate-500">{item.label}</span>
                          {item.href &&
                          (item.kind === "shop" || item.kind === "support" || item.kind === "docs") ? (
                            <a
                              href={item.href}
                              target="_blank"
                              rel="noreferrer"
                              className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                            >
                              {item.value.replace(/^https?:\/\//i, "")} ↗
                            </a>
                          ) : (
                            <code className="font-mono text-slate-800 dark:text-slate-100">{item.value}</code>
                          )}
                          <button
                            type="button"
                            onClick={() => onCopy(dKey, item.copyValue ?? item.value)}
                            className={`font-medium hover:underline ${
                              dStatus === "ok"
                                ? "text-emerald-600 dark:text-emerald-400"
                                : dStatus === "err"
                                  ? "text-rose-600 dark:text-rose-400"
                                  : "text-blue-600 dark:text-blue-400"
                            }`}
                          >
                            {dStatus === "ok" ? "已复制" : dStatus === "err" ? "复制失败" : "复制"}
                          </button>
                        </span>
                      );
                    })
                  ) : (
                    <span className="inline-flex items-center gap-1.5">
                      <span>{row.contact}</span>
                      <button
                        type="button"
                        onClick={() => onCopy(`${row.domain}:dossier:legacy`, row.contact)}
                        className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                      >
                        {copyState[`${row.domain}:dossier:legacy`] === "ok"
                          ? "已复制"
                          : copyState[`${row.domain}:dossier:legacy`] === "err"
                            ? "复制失败"
                            : "复制"}
                      </button>
                    </span>
                  )}
                </div>
              )}

              {row.adminNote && (
                <div className="border-l-2 border-amber-400 pl-2.5 text-slate-700 dark:border-amber-600 dark:text-slate-200">
                  <span className="font-semibold text-amber-800 dark:text-amber-300">核价/排雷备注：</span>
                  {row.adminNote}
                </div>
              )}
              {row.verifiedNote && row.verifiedNote !== row.adminNote && (
                <div className="border-l-2 border-slate-300 pl-2.5 dark:border-slate-700">
                  <span className="font-semibold">实证备注：</span>
                  {row.verifiedNote}
                </div>
              )}

              {(row.publicTelemetry?.modelWeekTokens != null ||
                mPerf?.tps != null ||
                (mPerf?.recentBars && mPerf.recentBars.length > 0)) && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-500 dark:text-slate-400 tabular-nums">
                  {row.publicTelemetry?.modelWeekTokens != null && (
                    <span>
                      本模型周吞吐：<strong className="text-slate-700 dark:text-slate-200">{formatTokenVol(row.publicTelemetry.modelWeekTokens)}</strong>
                    </span>
                  )}
                  {mPerf?.tps != null && (
                    <span>
                      实测速率：<strong className="text-slate-700 dark:text-slate-200">{mPerf.tps} t/s</strong>
                    </span>
                  )}
                  {mPerf?.recentBars && mPerf.recentBars.length > 0 && (
                    <span className="inline-flex items-center gap-1">
                      近期时段：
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
              )}
            </div>
          )}
        </div>
      </td>
    </tr>
  );
}
