import type {
  DomainCategory,
  DomainDimStatus,
  DomainVerdict,
  ProcurementCandidateRow,
  RateGradeCode,
  ServerDomainEvaluation,
} from "./api";

const LEGACY_UNPROBED_EVALUATION: ServerDomainEvaluation = {
  ruleVersion: "legacy",
  category: "text",
  verdict: "unprobed",
  passedCount: 0,
  totalDims: 6,
  vetoApplied: false,
  vetoScope: "none",
  reasonCodes: ["server_eval_missing"],
  missingRequired: [],
  rateGradeCode: "UNKNOWN",
  rateTrustLabel: "待核实",
  loggedInVerified: false,
  dimensions: [],
  evaluatedAt: "",
};

/** Single source of truth: consumes server `row.domainEvaluation` verbatim, never re-scores client-side. */
export function getServerEvaluation(
  row: Pick<ProcurementCandidateRow, "domainEvaluation"> | null | undefined,
): ServerDomainEvaluation {
  return row?.domainEvaluation ?? LEGACY_UNPROBED_EVALUATION;
}

/** Composite candidate identity key scoped to project + domain + group + rawModel. */
export function getCandidateRowKey(
  projectId: string,
  row: Pick<ProcurementCandidateRow, "domain" | "group" | "rawModel">,
): string {
  return `${projectId}::${row.domain}::${row.group || ""}::${row.rawModel || ""}`;
}

export const DOMAIN_VERDICT_META: Record<
  DomainVerdict,
  { label: string; shortLabel: string; order: number; badgeCls: string; activeCls: string }
> = {
  enterprise_ready: {
    label: "可交付",
    shortLabel: "可交付",
    order: 0,
    badgeCls: "bg-emerald-600 text-white",
    activeCls: "border-emerald-600 bg-emerald-600 text-white",
  },
  partial_verified: {
    label: "部分已核",
    shortLabel: "部分已核",
    order: 1,
    badgeCls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800",
    activeCls: "border-blue-600 bg-blue-600 text-white",
  },
  unprobed: {
    label: "待核验",
    shortLabel: "待核验",
    order: 2,
    badgeCls: "bg-slate-100 text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
    activeCls: "border-slate-700 bg-slate-700 text-white dark:border-slate-300 dark:bg-slate-200 dark:text-slate-900",
  },
  avoid: {
    label: "风控避雷",
    shortLabel: "避雷",
    order: 3,
    badgeCls: "bg-rose-100 text-rose-700 ring-1 ring-rose-300 dark:bg-rose-950/70 dark:text-rose-300 dark:ring-rose-800",
    activeCls: "border-rose-600 bg-rose-600 text-white",
  },
};

export const DOMAIN_DIM_STATUS_META: Record<DomainDimStatus, { label: string; toneCls: string; dotCls: string }> = {
  passed: { label: "通过", toneCls: "font-semibold text-emerald-700 dark:text-emerald-400", dotCls: "bg-emerald-500" },
  failed: { label: "未通过", toneCls: "font-semibold text-rose-600 dark:text-rose-400", dotCls: "bg-rose-500" },
  pending: { label: "待实测", toneCls: "text-slate-500 dark:text-slate-400", dotCls: "bg-slate-300 dark:bg-slate-600" },
  not_applicable: { label: "不适用", toneCls: "text-slate-400 dark:text-slate-500", dotCls: "bg-slate-200 dark:bg-slate-700" },
};

export const DOMAIN_CATEGORY_LABEL: Record<DomainCategory, string> = {
  text: "文本模型",
  image: "图片模型",
  video: "视频模型",
};

export const RATE_GRADE_META: Record<RateGradeCode, { label: string; shortLabel: string; toneCls: string }> = {
  "L-A": { label: "实付已核", shortLabel: "实付已核", toneCls: "text-emerald-700 dark:text-emerald-300" },
  "L-B": { label: "多源交叉核", shortLabel: "多源核", toneCls: "text-blue-700 dark:text-blue-300" },
  "L-C": { label: "站方自报", shortLabel: "自报", toneCls: "text-amber-700 dark:text-amber-300" },
  "L-D": { label: "待核汇率", shortLabel: "待核", toneCls: "text-slate-500 dark:text-slate-400" },
  UNKNOWN: { label: "待核实", shortLabel: "待核", toneCls: "text-slate-400 dark:text-slate-500" },
};

export function isTrustedRateGrade(code: RateGradeCode): boolean {
  return code === "L-A" || code === "L-B";
}

export function formatVetoScope(scope: ServerDomainEvaluation["vetoScope"]): string {
  return scope === "site" ? "全站风控" : scope === "group" ? "分组风控" : "";
}

const REASON_CODE_LABELS: Record<string, string> = {
  server_eval_missing: "尚未生成服务端核验结论", passive_only_unverified: "仅有公开观测，缺少主动实测",
  active_t2_probe: "主动实压核验", rate_unverified: "充值汇率待核实", rate_verification: "充值汇率核验",
  traffic_scale: "公开体量指标", traffic_unmeasured: "体量待观测", traffic_scale_sufficient: "体量达标",
  traffic_scale_small: "公开体量偏小", traffic_below_enterprise_tier: "中盘体量待复核",
  text_anti_downgrade_probe: "防降智实测", text_same_family_probe: "目标模型族防降智复测",
  anti_downgrade_passed: "满血防降智通过", anti_downgrade_failed: "同族模型实测降智",
  anti_downgrade_failed_other_family: "站内他模实测降智", anti_downgrade_suspect: "防降智结果存疑",
  anti_downgrade_other_family_only: "仅含他族模型实测记录", anti_downgrade_untested: "待测防降智",
  cross_category_text_downgrade_warning: "该站文本模型曾有降智记录", model_tier_mismatch: "型号档位不匹配",
  image_pixel_probe: "生图实测像素", image_same_family_probe: "同族生图复测",
  image_pixel_verified: "实测出图像素通过", image_pixel_undersized: "实测分辨率疑似缩水",
  image_pixel_untested: "待测出图像素", image_other_family_only: "仅含他模生图记录",
  video_async_delivery_probe: "视频异步成片实测", video_same_family_probe: "同族视频出片复测",
  video_actual_spec: "实测成片规格", video_async_delivery_verified: "异步出片实测通过",
  video_async_delivery_failed: "异步出片实测失败", video_async_delivery_untested: "待测视频成片",
  video_spec_unmeasured: "缺少成片规格记录", video_24h_sr_degraded: "近24h模型成功率偏低",
  video_other_family_only: "仅含他模出片记录", billing_reconciliation: "账单实扣对账",
  billing_refund_net: "失败任务退费净额实测", billing_verified: "账单对账通过",
  billing_reconciliation_unmeasured: "账单对账待实测", billing_ratio_failed: "实测扣费倍率异常",
  billing_ratio_inflated: "实测扣费倍率偏高", bill_drift_failed: "三单对账不通过",
  bill_drift_excessive: "三单漂移超限", paid_rate_mismatch: "实到汇率与标称不符",
  failed_task_net_charged: "失败任务未全额退费", error_still_charged: "报错仍扣费",
  refund_net_zero_verified: "失败退费净扣为0", error_not_charged_verified: "报错不扣费",
  refund_net_unmeasured: "失败退费待实测", capacity_stress_probe: "阶梯并发与吞吐压测",
  capacity_verified: "并发压测通过", capacity_stress_failed: "并发承压不达标",
  capacity_below_enterprise_threshold: "已测并发低于门槛", capacity_unmeasured: "并发吞吐待实测",
  stability_metrics: "30日可达率与晚高峰", stability_verified: "稳定性达标",
  stability_degraded: "稳定性不达标", stability_fluctuating: "稳定性存在波动",
  stability_unmeasured: "稳定性待观测", stability_baseline_missing: "缺少30日稳定基线",
  contact_reachable: "已登记商务直连", contact_missing: "暂无商务直连",
  veto_site_flagged: "站点已标记风控预警", veto_site_flag_reason: "站点存在风控异常",
  veto_site_blacklisted: "站点已入黑名单", veto_site_self_use: "自用站点不采买",
  veto_site_billing_fraud: "存在计费异常风险", veto_site_billing_ratio_inflated: "存在暗倍扣费风险",
  veto_site_error_still_charged: "报错仍扣费风控否决", veto_site_failed_task_charged: "失败任务扣费风控否决",
  veto_site_bill_drift_fail: "三单对账失败否决", veto_site_delivery_rejected: "全站交付风控否决",
  veto_site_hard_violation: "命中全站硬风控", veto_group_anti_downgrade: "该分组防降智未过",
  veto_group_trap: "命中价格或目录陷阱", veto_group_model_missing_post_login: "登录后后台无该型号",
  veto_group_model_tier_mismatch: "目标分组型号档位不符", veto_group_delivery_rejected: "目标分组风控否决",
};

export function formatReasonCode(code: string): string {
  const key = code.trim();
  return key ? (REASON_CODE_LABELS[key] ?? key.replace(/[_-]+/g, " ")) : "";
}

export function formatReasonCodes(codes: readonly string[] | undefined): string[] {
  if (!codes?.length) return [];
  return Array.from(new Set(codes.map(formatReasonCode).filter(Boolean)));
}

/** Pure count tally over server verdicts (never re-scores). */
export function computeDomainCounts(
  rows: readonly Pick<ProcurementCandidateRow, "domainEvaluation">[],
): Record<DomainVerdict, number> {
  const counts: Record<DomainVerdict, number> = {
    enterprise_ready: 0,
    partial_verified: 0,
    unprobed: 0,
    avoid: 0,
  };
  for (const row of rows) counts[getServerEvaluation(row).verdict] += 1;
  return counts;
}
