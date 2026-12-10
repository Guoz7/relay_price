export type PriceZone = "extreme-low-risk" | "low-watch" | "mainstream" | "premium" | "free";

export type ScenePresetId = "personal" | "production" | "enterprise" | "geek";

export type PartnerTier = "self" | "certified" | "affiliate" | "standard";

export interface PriceZoneMeta {
  zone: PriceZone;
  label: string;
  shortLabel: string;
  tone: "rose" | "amber" | "slate" | "indigo" | "emerald";
  description: string;
}

export const PRICE_ZONE_META: Record<PriceZone, PriceZoneMeta> = {
  "extreme-low-risk": {
    zone: "extreme-low-risk",
    label: "极低价 · 建议核实",
    shortLabel: "极低价风险",
    tone: "rose",
    description: "报价低于同模型市场中位价 15%（或超低按次通道），请先小额试跑并核查稳定性与模型一致性",
  },
  "low-watch": {
    zone: "low-watch",
    label: "低价 · 关注稳定性",
    shortLabel: "低价观察",
    tone: "amber",
    description: "处于市场中位价 15%–60% 区间，性价比较高，建议重点关注近 30 天在线率与首字延迟",
  },
  mainstream: {
    zone: "mainstream",
    label: "主流稳健带",
    shortLabel: "主流稳健",
    tone: "slate",
    description: "处于市场中位价 60%–180% 的主流合理区间",
  },
  premium: {
    zone: "premium",
    label: "溢价服务带",
    shortLabel: "溢价",
    tone: "indigo",
    description: "高于市场中位价 180%，建议核对是否提供企业 SLA、专属支持或合规开票等附加价值",
  },
  free: {
    zone: "free",
    label: "免费体验通道",
    shortLabel: "免费体验",
    tone: "emerald",
    description: "仅供 0 元体验与 PoC 测试，通常有额度或并发限制，不建议直接用于生产流量",
  },
};

export function classifyPriceZone(
  monthlyCny: number | null | undefined,
  medianMonthlyCny: number | null | undefined,
  opts?: { isFree?: boolean; kind?: string | null; callCny?: number | null },
): PriceZone {
  const isCall = opts?.kind === "call" || (opts?.callCny != null && (monthlyCny == null || monthlyCny < 0));
  if (opts?.isFree || monthlyCny === 0 || (isCall && opts?.callCny === 0)) {
    return "free";
  }
  if (isCall) {
    if (opts?.callCny != null && opts.callCny > 0 && opts.callCny < 0.05) {
      return "extreme-low-risk";
    }
    return "mainstream";
  }
  if (monthlyCny != null && monthlyCny > 0 && medianMonthlyCny != null && medianMonthlyCny > 0) {
    const ratio = monthlyCny / medianMonthlyCny;
    if (ratio < 0.15) return "extreme-low-risk";
    if (ratio < 0.6) return "low-watch";
    if (ratio <= 1.8) return "mainstream";
    return "premium";
  }
  return "mainstream";
}

export interface SelfOperatedProfile {
  canonicalDomain: string;
  matchDomains: string[];
  brand: string;
  badge: string;
  tagline: string;
  supportsInvoice: boolean;
  supportsContract: boolean;
  supportsSlaDoc: boolean;
  /** Honest scope of the SLA claim: no standing SLA document, only what a signed purchase agreement states. */
  slaDocNote: string;
  pricingModelSummary: string;  verifiedCommitments: Array<{
    title: string;
    detail: string;
    evidenceLink?: string;
  }>;
}

export const SELF_OPERATED_PROFILES: SelfOperatedProfile[] = [
  {
    canonicalDomain: "agentied.top",
    matchDomains: ["agentied.top", "free.agentied.top"],
    brand: "Agentied API",
    badge: "平台自营",
    tagline: "主推 DeepSeek 按量 · 全站 1:1 人民币透明直算",
    supportsInvoice: true,
    supportsContract: true,
    supportsSlaDoc: true,
    slaDocNote: "按正式书面采购协议核定",
    pricingModelSummary: "全站 1:1 人民币口径（1 元 = 500,000 额度），价表与计费同源配置，可逐笔核对",
    verifiedCommitments: [
      {
        title: "1:1 人民币透明计费",
        detail: "全站按 Price=1、USDExchangeRate=1 运行，单价直接对应人民币，拒绝隐藏倍率换算",
      },
      {
        title: "网站抓价可达率与公开同源监测",
        detail: "与所有第三方中转站使用同一套网站抓价与心跳采样，网站抓价可达率的原始记录随时可查；模型级探活正式上线前，不对外承诺首字耗时或模型在线率",
        evidenceLink: "/governance",
      },
      {
        title: "企业合规采购与开票对接",
        detail: "支持对公签约与开具增值税专票/普票（按正式书面采购协议核定）",
        evidenceLink: "/business",
      },
      {
        title: "自然排序零加权承诺",
        detail: "平台所有列表强制标注「平台自营」，排序算法禁止读取自营身份进行任何暗箱加分",
        evidenceLink: "/governance",
      },
    ],
  },
  {
    canonicalDomain: "api.odys.work",
    matchDomains: ["api.odys.work", "odys.work"],
    brand: "Odys API",
    badge: "平台自营",
    tagline: "多模型聚合通道（DeepSeek / GPT 等）",
    supportsInvoice: true,
    supportsContract: true,
    supportsSlaDoc: true,
    slaDocNote: "按正式书面采购协议核定",
    pricingModelSummary: "覆盖 DeepSeek / GPT 等主流模型，网站抓价可达率与公开同源监测数据均可查",
    verifiedCommitments: [
      {
        title: "网站抓价可达率与公开同源监测",
        detail: "网站抓价可达率与 30 天心跳由全站统一采集系统记录，不设自营豁免或独立白名单接口；模型级探活正式上线前不对外承诺首字耗时或模型在线率",
        evidenceLink: "/governance",
      },
      {
        title: "企业对公采购与开票支持",
        detail: "可纳入 RelayPrice 企业采购洽谈，支持书面合同与发票对接（按正式书面采购协议核定）",
        evidenceLink: "/business",
      },
      {
        title: "自然排序零加权承诺",
        detail: "强制披露「平台自营」身份，与头部第三方站同台公开比价",
        evidenceLink: "/governance",
      },
    ],
  },
];

function cleanDomain(domain: string | null | undefined): string {
  return (domain || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "");
}

/**
 * Display-layer helper ONLY.
 * Governance redline #1: NEVER import or call this inside ranking, scoring, or shield algorithms.
 */
export function getSelfOperatedProfile(domain: string | null | undefined): SelfOperatedProfile | null {
  const d = cleanDomain(domain);
  if (!d) return null;
  for (const profile of SELF_OPERATED_PROFILES) {
    if (profile.matchDomains.some((m) => d === m || d.endsWith(`.${m}`))) {
      return profile;
    }
  }
  return null;
}

export function isSelfOperatedDomain(domain: string | null | undefined): boolean {
  return getSelfOperatedProfile(domain) !== null;
}

export interface HiddenCostSummary {
  retryRiskLevel: "low" | "medium" | "high" | "unknown";
  downtimeHoursMonth: number | null;
  retryLabel: string;
  ttftGrade: "fast" | "normal" | "slow" | "unknown";
  ttftMs: number | null;
  ttftLabel: string;
  billingStars: number;
  billingLabel: string;
  complianceGapCount: number;
  complianceKnown: boolean;
  missingCompliance: string[];
  hasInvoice: boolean;
  hasContract: boolean;
  hasSla: boolean;
}

export function computeHiddenCosts(input: {
  uptime30d: number | null | undefined;
  verifTtftMs?: number | null;
  medianMs?: number | null;
  verifLevel?: string | null;
  hasCaveatGroups?: boolean;
  topupPrice?: number | null;
  priceZone?: PriceZone | null;
  supportsInvoice?: boolean;
  supportsContract?: boolean;
  supportsSla?: boolean;
}): HiddenCostSummary {
  const uptime = input.uptime30d != null && Number.isFinite(input.uptime30d) ? input.uptime30d : null;
  let retryRiskLevel: HiddenCostSummary["retryRiskLevel"] = "unknown";
  let downtimeHoursMonth: number | null = null;
  let retryLabel = "暂无30天数据";
  if (uptime != null) {
    downtimeHoursMonth = Math.round(((100 - Math.min(100, Math.max(0, uptime))) / 100) * 720 * 10) / 10;
    if (uptime >= 99) {
      retryRiskLevel = "low";
      retryLabel = downtimeHoursMonth <= 0.1 ? "极低（近30天全通）" : `低（月约 ${downtimeHoursMonth}h 波动）`;
    } else if (uptime >= 95) {
      retryRiskLevel = "medium";
      retryLabel = `中等（月约 ${downtimeHoursMonth}h 不可用）`;
    } else {
      retryRiskLevel = "high";
      retryLabel = `较高（月约 ${downtimeHoursMonth}h 不可用）`;
    }
  }

  const rawMs = input.verifTtftMs ?? input.medianMs ?? null;
  const ttftMs = rawMs != null && Number.isFinite(rawMs) && rawMs > 0 ? Math.round(rawMs) : null;
  let ttftGrade: HiddenCostSummary["ttftGrade"] = "unknown";
  let ttftLabel = "暂无测速";
  if (ttftMs != null) {
    if (ttftMs < 500) {
      ttftGrade = "fast";
      ttftLabel = `${ttftMs}ms · 极快`;
    } else if (ttftMs <= 1500) {
      ttftGrade = "normal";
      ttftLabel = `${(ttftMs / 1000).toFixed(2)}s · 正常`;
    } else {
      ttftGrade = "slow";
      ttftLabel = `${(ttftMs / 1000).toFixed(2)}s · 偏慢`;
    }
  }

  const vl = (input.verifLevel || "L0").trim();
  let stars = 3;
  if (vl === "L4+" || vl === "L2+") stars += 1;
  if (input.topupPrice != null && input.topupPrice > 0) stars += 1;
  if (vl === "L2!") stars -= 2;
  if (input.priceZone === "extreme-low-risk") stars -= 1;
  if (input.hasCaveatGroups) stars = Math.min(3, stars - 1);
  stars = Math.max(1, Math.min(5, stars));
  const billingLabel =
    vl === "L2!"
      ? "实测存在风险预警"
      : input.hasCaveatGroups
        ? "含特殊限制分组，需核对实际扣费"
        : stars >= 5
          ? "已实测且公开计费透明"
          : stars >= 4
            ? "公开计费较清晰"
            : "建议先小额实测扣费口径";

  const hasInvoice = Boolean(input.supportsInvoice);
  const hasContract = Boolean(input.supportsContract);
  const hasSla = Boolean(input.supportsSla);
  const complianceKnown = hasInvoice || hasContract || hasSla;
  const missingCompliance: string[] = [];
  if (!hasInvoice) missingCompliance.push("未登记增值税发票");
  if (!hasContract) missingCompliance.push("未登记书面合同");
  if (!hasSla) missingCompliance.push("未登记 SLA 文件");

  return {
    retryRiskLevel,
    downtimeHoursMonth,
    retryLabel,
    ttftGrade,
    ttftMs,
    ttftLabel,
    billingStars: stars,
    billingLabel,
    complianceGapCount: missingCompliance.length,
    complianceKnown,
    missingCompliance,
    hasInvoice,
    hasContract,
    hasSla,
  };
}
