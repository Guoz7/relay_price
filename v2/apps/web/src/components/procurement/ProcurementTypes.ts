import type {
  DomainVerdict,
  ProcurementCandidateRow,
  ProcurementCategory,
  ProcurementProjectSummary,
  ProcurementStage,
  RateGradeCode,
} from "../../lib/api";

export const STAGE_META: Record<ProcurementStage, { label: string; badgeCls: string }> = {
  shortlisted: {
    label: "待核实",
    badgeCls:
      "bg-slate-100 text-slate-700 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
  },
  stage25_verified: {
    label: "已登核价",
    badgeCls:
      "bg-blue-50 text-blue-700 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800",
  },
  gate2_approved: {
    label: "批准试充",
    badgeCls:
      "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800",
  },
  pilot_testing: {
    label: "试跑对账",
    badgeCls:
      "bg-purple-50 text-purple-700 ring-purple-200 dark:bg-purple-950/60 dark:text-purple-300 dark:ring-purple-800",
  },
  gate3_primary: {
    label: "主力上线",
    badgeCls:
      "bg-emerald-100 text-emerald-800 ring-emerald-300 dark:bg-emerald-950/80 dark:text-emerald-200 dark:ring-emerald-700",
  },
  gate3_backup: {
    label: "热备上线",
    badgeCls:
      "bg-teal-50 text-teal-800 ring-teal-200 dark:bg-teal-950/60 dark:text-teal-200 dark:ring-teal-800",
  },
  trap_rejected: {
    label: "已淘汰",
    badgeCls:
      "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800",
  },
};

export const CATEGORY_LABELS: Record<ProcurementCategory | "all", string> = {
  all: "全部采购立项",
  image: "图片模型",
  video: "视频模型",
  text: "文本模型",
};

export type ProcurementSortKey =
  | "enterprise"
  | "tpm"
  | "traffic"
  | "capacity"
  | "score"
  | "price"
  | "sr24h"
  | "default";

export type RateFilterValue = "all" | "trusted" | RateGradeCode;
export type VerdictFilterValue = "all" | DomainVerdict;

export interface EnterpriseDisplayTelemetry {
  traffic?: {
    tier?: "mega" | "large" | "medium" | "small" | "unknown";
    label?: string;
    rank?: number | null;
    reqs24h?: number | null;
    sr24h?: number | null;
    weekTokens?: number | null;
    ageDays?: number | null;
    clusterSize?: number | null;
  };
  stress?: {
    maxConcurrencyPassed?: number | null;
    measuredTpm?: number | null;
    l1Concurrency?: number | null;
    channelMonitorCount?: number | null;
  };
  stability?: {
    uptime30d?: number | null;
    peakRate?: number | null;
    peakMedianMs?: number | null;
    peakDropPct?: number | null;
    priceHikes90d?: number | null;
  };
  contacts?: {
    hasContact?: boolean;
    wechat?: string[];
    qq?: string[];
    telegram?: string[];
    supportUrl?: string | null;
    shopUrl?: string | null;
    docsUrl?: string | null;
  };
}

export type ProcurementCandidateRowWithEnterprise = ProcurementCandidateRow & {
  enterprise?: EnterpriseDisplayTelemetry | null;
};

export interface DirectContactItem {
  id: string;
  kind: "wechat" | "qq" | "telegram" | "shop" | "support" | "docs";
  label: string;
  value: string;
  copyValue?: string;
  href?: string;
}

export interface DecisionFormState {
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

export interface ProjectFormState {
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

export const TRAFFIC_TIER_ORDER: Record<string, number> = {
  mega: 0,
  large: 1,
  medium: 2,
  small: 3,
  unknown: 4,
};

export function formatTokenVol(n: number | null | undefined): string {
  if (n == null || n <= 0) return "0";
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(0)}M`;
  return `${Math.round(n)}`;
}

export function formatReqVol(n: number | null | undefined): string {
  if (n == null || n <= 0) return "";
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M次/天`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万次/天`;
  return `${n.toLocaleString()}次/天`;
}

export function formatTpm(tpm: number | null | undefined): string {
  if (tpm == null || !Number.isFinite(tpm) || tpm <= 0) return "";
  if (tpm >= 1_000_000) return `${(tpm / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M TPM`;
  if (tpm >= 10_000) return `${Math.round(tpm / 1_000)}K TPM`;
  if (tpm >= 1_000) return `${(tpm / 1_000).toFixed(1).replace(/\.0$/, "")}K TPM`;
  return `${Math.round(tpm)} TPM`;
}

export function formatTopRank(rank: number | null | undefined): string {
  if (rank == null || !Number.isFinite(rank) || rank <= 0) return "";
  if (rank >= 10_000) {
    const wan = rank / 10_000;
    return `Top ${wan >= 10 ? Math.round(wan) : wan.toFixed(1).replace(/\.0$/, "")}万`;
  }
  return `Top ${Math.round(rank).toLocaleString()}`;
}

export function formatTrafficTier(tier?: string, label?: string): string {
  if (tier === "mega") return "超大盘";
  if (tier === "large") return "大盘";
  if (tier === "medium") return "中盘";
  if (tier === "small") return "小盘";
  const clean = (label || "").trim();
  return clean && clean.toLowerCase() !== "unknown" ? clean : "";
}

export function formatOnboardingGateZh(gate: string | null | undefined): string {
  const g = (gate || "").trim().toUpperCase();
  if (g === "TURNSTILE") return "人机验证";
  if (g === "EMAIL_CODE" || g === "EMAIL") return "邮箱验证";
  if (g === "AUTO") return "免验注册";
  if (g === "MANUAL") return "人工录入";
  return g;
}

function safeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function formatTelegramContact(raw: string): { display: string; copyValue: string; href?: string } {
  const trimmed = raw.trim();
  const safeUrl = safeExternalUrl(trimmed);
  if (safeUrl) {
    const m = safeUrl.match(/^https?:\/\/(?:t\.me|telegram\.me)\/([A-Za-z0-9_+]+)$/i);
    const slug = m?.[1];
    if (slug) {
      return { display: slug.startsWith("+") ? slug : `@${slug}`, copyValue: safeUrl, href: safeUrl };
    }
    return { display: trimmed.replace(/^https?:\/\//i, ""), copyValue: safeUrl, href: safeUrl };
  }
  const cleanHandle = trimmed.replace(/^@+/, "");
  const display = trimmed.startsWith("@") ? trimmed : `@${cleanHandle}`;
  const href = /^[A-Za-z0-9_]{3,}$/.test(cleanHandle) ? `https://t.me/${cleanHandle}` : undefined;
  return { display, copyValue: display, href };
}

export function extractDirectContacts(
  contacts: EnterpriseDisplayTelemetry["contacts"] | undefined,
): DirectContactItem[] {
  if (!contacts) return [];
  const items: DirectContactItem[] = [];
  const seen = new Set<string>();
  const push = (item: DirectContactItem) => {
    const key = `${item.kind}:${item.value.toLowerCase()}`;
    if (!item.value || seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };
  for (const [idx, raw] of (contacts.wechat ?? []).entries()) {
    const v = typeof raw === "string" ? raw.trim() : "";
    if (v) push({ id: `wx-${idx}`, kind: "wechat", label: "微信", value: v, copyValue: v });
  }
  for (const [idx, raw] of (contacts.qq ?? []).entries()) {
    const v = typeof raw === "string" ? raw.trim() : "";
    if (v) push({ id: `qq-${idx}`, kind: "qq", label: "QQ群", value: v, copyValue: v });
  }
  for (const [idx, raw] of (contacts.telegram ?? []).entries()) {
    const v = typeof raw === "string" ? raw.trim() : "";
    if (!v) continue;
    const tg = formatTelegramContact(v);
    push({ id: `tg-${idx}`, kind: "telegram", label: "TG", value: tg.display, copyValue: tg.copyValue, href: tg.href });
  }
  const shopHref = safeExternalUrl(contacts.shopUrl);
  if (shopHref) push({ id: "shop", kind: "shop", label: "发卡铺", value: shopHref, copyValue: shopHref, href: shopHref });
  const supportHref = safeExternalUrl(contacts.supportUrl);
  if (supportHref) push({ id: "support", kind: "support", label: "在线客服", value: supportHref, copyValue: supportHref, href: supportHref });
  const docsHref = safeExternalUrl(contacts.docsUrl);
  if (docsHref) push({ id: "docs", kind: "docs", label: "官方文档", value: docsHref, copyValue: docsHref, href: docsHref });
  return items;
}

export function hasDirectContact(r: ProcurementCandidateRowWithEnterprise): boolean {
  const c = r.enterprise?.contacts;
  if (
    c?.hasContact ||
    (c?.wechat && c.wechat.length > 0) ||
    (c?.qq && c.qq.length > 0) ||
    (c?.telegram && c.telegram.length > 0) ||
    Boolean(c?.supportUrl) ||
    Boolean(c?.shopUrl)
  ) {
    return true;
  }
  return Boolean(r.contact);
}

export function summarizeProcurementNote(note: string): string {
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

export function downloadTextFile(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob(["\ufeff", content], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildInquiryDraft(
  proj: ProcurementProjectSummary,
  r: ProcurementCandidateRow,
  volume: number,
): string {
  const callUnitLabel = proj.category === "text" ? "元/次" : proj.unitLabel;
  const priceDesc =
    r.kind === "call" && r.effectiveUnitCny != null
      ? `按次 ¥${r.effectiveUnitCny} (${callUnitLabel})`
      : `按量 ¥${r.effectiveUnitCny ?? "?"} / ¥${r.effectiveOutputCny ?? "?"} 每百万 token`;
  return [
    `您好，我们在评估「${proj.title}」（目标型号：${r.rawModel}）的企业级批量 API 采购，预计采购规模约 ${volume.toLocaleString()}（${proj.unitLabel}口径），用于商业网关长期主备接入。`,
    `目前看到贵站「${r.group}」分组报价为 ${priceDesc}。烦请协助确认：`,
    `1. 真实充值人民币兑率（1 美元额度对应实付人民币）、大额充值阶梯折扣及最低试充门槛；`,
    `2. 不同分辨率/时长/参考图编辑场景是否存在额外阶梯加价；`,
    `3. 支持的原生接口协议、单客并发/RPM 保底容量及下游商业转售条款；`,
    `4. 确认无误后我们先做 ¥10–¥20 微额试充与三单账单对账，验收通过即切入生产主备流量。`,
  ].join("\n");
}
