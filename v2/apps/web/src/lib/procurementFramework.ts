import type { ProcurementCandidateRow, ProcurementCategory, ProcurementProjectSummary } from "./api";

export interface FrameworkEnterpriseRecord {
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
  antiDowngrade?: {
    status?: "pass" | "fail" | "suspect" | "untested";
    model?: string | null;
    echoModel?: string | null;
    rtLow?: number | null;
    rtHigh?: number | null;
    iqPassed?: number | null;
    iqTotal?: number | null;
    source?: string | null;
    probedAt?: string | null;
    reason?: string | null;
  };
  billing?: {
    status?: "pass" | "fail" | "untested";
    ratio?: number | null;
    errorStillCharged?: boolean | null;
    context16kOk?: boolean | null;
    toolCallOk?: boolean | null;
    promptCacheHit?: boolean | null;
    probedAt?: string | null;
  };
  stress?: {
    status?: "pass" | "fail" | "untested";
    maxConcurrencyPassed?: number | null;
    maxConcurrencyTested?: number | null;
    rateLimit429At?: number | null;
    measuredTpm?: number | null;
    measuredAggTps?: number | null;
    p50Ms?: number | null;
    p95Ms?: number | null;
    ttftP50Ms?: number | null;
    l1Concurrency?: number | null;
    channelMonitorCount?: number | null;
    probedAt?: string | null;
  };
  stability?: {
    status?: "pass" | "fail" | "warn" | "untested";
    uptime30d?: number | null;
    peakRate?: number | null;
    peakMedianMs?: number | null;
    peakDropPct?: number | null;
    sr24h?: number | null;
    statusPage24h?: number | null;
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
  media?: {
    imageActualPx?: string | null;
    imageModel?: string | null;
    imageLatencyMs?: number | null;
  };
  delivery?: {
    score?: number;
    maxScore?: number;
    verdict?: "enterprise_ready" | "partial_verified" | "veto_rejected" | "unprobed";
    passedGates?: string[];
    failedGates?: string[];
    vetoReasons?: string[];
  };
  verification?: {
    tier?: string;
    tierLevel?: number;
    tierLabel?: string;
    clusterSize?: number | null;
    isClusterPrimary?: boolean | null;
    layers?: {
      t0?: { done?: boolean; summary?: string };
      t1?: { done?: boolean; summary?: string };
      t2?: { done?: boolean; summary?: string };
      t3?: { done?: boolean; summary?: string };
    };
    headline?: string | null;
    blindspots?: string[];
    nextAction?: string | null;
    nextCostCny?: number | null;
  } | null;
  paidVerify?: {
    topupCny?: number | null;
    effectiveRateCnyPerUsd?: number | null;
    rateMatchesClaimed?: boolean | null;
    context32kOk?: boolean | null;
    cacheHitVerified?: boolean | null;
    maxConcurrencyPassed?: number | null;
    sustainedTpm?: number | null;
  } | null;
}

export type FrameworkTone = "ok" | "warn" | "fail" | "muted" | "strong";

export interface FrameworkRowItem {
  label: string;
  value: string;
  tone?: FrameworkTone;
  mono?: boolean;
  title?: string;
}

export interface FrameworkDimensionCard {
  index: number;
  title: string;
  statusText: string | null;
  statusTone: FrameworkTone;
  rows: FrameworkRowItem[];
  footnote?: string | null;
}

export interface FrameworkTierStep {
  key: "t0" | "t1" | "t2" | "t3";
  label: string;
  done: boolean;
  summary: string;
}

export interface StandardProcurementDossier {
  category: ProcurementCategory;
  categoryTitle: string;
  familyLabel: string;
  familyKey: string;
  effectiveTier: "T0" | "T1" | "T2" | "T3" | "T4";
  passedLabels: string[];
  failedLabels: string[];
  score: number;
  maxScore: number;
  verdict: "enterprise_ready" | "partial_verified" | "veto_rejected" | "untested";
  headline: string;
  blindspots: string[];
  nextAction: string;
  nextCostCny: number | null;
  clusterSize: number | null;
  isClusterPrimary: boolean;
  tiers: FrameworkTierStep[];
  dimensions: FrameworkDimensionCard[];
}

export function detectModelFamily(
  slug: string | null | undefined,
  category: ProcurementCategory,
): { family: string; key: string } {
  const s = (slug || "").toLowerCase();
  if (s.includes("gpt-image")) return { family: "GPT Image", key: "gpt-image" };
  if (/(?:^|[-_])(gpt|o1|o3|o4|codex|chatgpt)/.test(s)) return { family: "GPT", key: "gpt" };
  if (s.includes("claude")) return { family: "Claude", key: "claude" };
  if (s.includes("deepseek")) return { family: "DeepSeek", key: "deepseek" };
  if (s.includes("gemini")) return { family: "Gemini", key: "gemini" };
  if (s.includes("seedance")) return { family: "Seedance", key: "seedance" };
  if (s.includes("seedream")) return { family: "Seedream", key: "seedream" };
  if (s.includes("sora")) return { family: "Sora", key: "sora" };
  if (s.includes("veo")) return { family: "Veo", key: "veo" };
  if (s.includes("kling")) return { family: "可灵 Kling", key: "kling" };
  if (s.includes("minimax") || s.includes("hailuo")) return { family: "海螺 MiniMax", key: "minimax" };
  if (s.includes("vidu")) return { family: "Vidu", key: "vidu" };
  if (s.includes("wan")) return { family: "通义万相", key: "wan" };
  if (s.includes("z-image")) return { family: "Z-Image", key: "z-image" };
  if (s.includes("midjourney") || s.includes("mj_")) return { family: "Midjourney", key: "midjourney" };
  if (s.includes("nano-banana")) return { family: "Nano Banana", key: "nano-banana" };
  if (s.includes("flux")) return { family: "Flux", key: "flux" };
  if (s.includes("qwen")) return { family: "通义 Qwen", key: "qwen" };
  if (s.includes("glm")) return { family: "智谱 GLM", key: "glm" };
  if (s.includes("grok")) return { family: "Grok", key: "grok" };
  if (s.includes("kimi")) return { family: "Kimi", key: "kimi" };
  if (s.includes("doubao")) return { family: "豆包", key: "doubao" };
  if (category === "image") return { family: "图片模型", key: "image" };
  if (category === "video") return { family: "视频模型", key: "video" };
  return { family: "文本模型", key: "text" };
}

export function isSameModelFamily(
  probedModel: string | null | undefined,
  projectSlug: string,
  category: ProcurementCategory,
): boolean {
  if (!probedModel) return false;
  const target = detectModelFamily(projectSlug, category);
  const probed = detectModelFamily(probedModel, category);
  if (target.key === "text" || target.key === "image" || target.key === "video") return true;
  return target.key === probed.key;
}

function fmtTokenVol(n: number | null | undefined): string {
  if (n == null || n <= 0) return "—";
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(0)}M`;
  return `${Math.round(n)}`;
}

function fmtReqVol(n: number | null | undefined): string {
  if (n == null || n <= 0) return "—";
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M次/天`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万次/天`;
  return `${n.toLocaleString()}次/天`;
}

function fmtTopRank(rank: number | null | undefined): string {
  if (rank == null || rank <= 0) return "—";
  if (rank <= 10_000) return `Top ${Math.max(1, Math.round(rank / 1000))}千`;
  if (rank < 1_000_000) return `Top ${Math.round(rank / 10_000)}万`;
  return `Top ${(rank / 10_000).toFixed(0)}万`;
}

function fmtTpm(tpm: number | null | undefined): string {
  if (tpm == null || tpm <= 0) return "—";
  if (tpm >= 1_000_000) return `${(tpm / 1_000_000).toFixed(2)}M TPM`;
  if (tpm >= 10_000) return `${(tpm / 10_000).toFixed(1)}万 TPM`;
  return `${Math.round(tpm).toLocaleString()} TPM`;
}

function fmtBillingRatio(ratio: number | null | undefined): string {
  if (ratio == null || !Number.isFinite(ratio)) return "未测";
  return `${Number(ratio.toFixed(2))}×`;
}

function fmtProbeDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[2]}-${m[3]}` : iso.slice(0, 10);
}

function fmtTrafficTier(tier: string | undefined, label?: string): string {
  if (tier === "mega") return "超大盘";
  if (tier === "large") return "大盘";
  if (tier === "medium") return "中盘";
  if (tier === "small") return "小盘";
  return label ? label.replace(/\s*\([^)]+\)/, "") : "未测";
}

function fmtRateGradeZh(grade: string | null | undefined): string {
  const g = (grade || "").trim();
  if (!g) return "";
  if (g.startsWith("L-A")) return "已核";
  if (g.startsWith("L-B")) return "多源核";
  if (g.startsWith("L-C")) return "自报";
  if (g.startsWith("L-D")) return "待核";
  return g;
}

function fmtBool(v: boolean | null | undefined, okText = "通过 ✓", failText = "未通过 ✗"): { text: string; tone: FrameworkTone } {
  if (v === true) return { text: okText, tone: "ok" };
  if (v === false) return { text: failText, tone: "warn" };
  return { text: "未测", tone: "muted" };
}

export function buildStandardProcurementDossier(
  project: ProcurementProjectSummary,
  row: ProcurementCandidateRow,
  ent: FrameworkEnterpriseRecord | null,
): StandardProcurementDossier {
  const category = project.category;
  const { family: familyLabel, key: familyKey } = detectModelFamily(project.modelSlug, category);
  const categoryTitle =
    category === "image"
      ? `图片模型标准 6 维核验 · ${familyLabel}`
      : category === "video"
        ? `视频模型标准 6 维核验 · ${familyLabel}`
        : `文本模型标准 6 维核验 · ${familyLabel}`;

  const traffic = ent?.traffic;
  const ad = ent?.antiDowngrade;
  const bill = ent?.billing;
  const st = ent?.stress;
  const stab = ent?.stability;
  const media = ent?.media;
  const ver = ent?.verification;
  const pv = ent?.paidVerify;
  const deliv = ent?.delivery;
  const mPerf = row.publicTelemetry?.modelPerf24h;

  const clusterSize = ver?.clusterSize ?? traffic?.clusterSize ?? null;
  const isClusterPrimary = Boolean(ver?.isClusterPrimary);
  const peakRate = stab?.peakRate ?? null;
  const priceHikes90d = stab?.priceHikes90d ?? null;
  const hasContact = Boolean(
    ent?.contacts?.hasContact ||
      (ent?.contacts?.wechat?.length ?? 0) > 0 ||
      (ent?.contacts?.qq?.length ?? 0) > 0 ||
      (ent?.contacts?.telegram?.length ?? 0) > 0 ||
      ent?.contacts?.supportUrl ||
      row.contact,
  );

  // --- Dimension 1: 流量体量 (Shared standard across all 3 categories) ---
  const trafficTierLabel = fmtTrafficTier(traffic?.tier, traffic?.label);
  const trafficPass =
    traffic?.tier === "mega" ||
    traffic?.tier === "large" ||
    (row.publicTelemetry?.dailyAvgTokens ?? 0) >= 10e9 ||
    (row.trafficRank != null && row.trafficRank <= 1_000_000);
  const dim1: FrameworkDimensionCard = {
    index: 1,
    title: "1. 流量体量",
    statusText: trafficPass ? `${trafficTierLabel} ✓` : trafficTierLabel !== "未测" ? trafficTierLabel : null,
    statusTone: trafficPass ? "ok" : "muted",
    rows: [
      {
        label: "体量档位",
        value:
          traffic?.label && traffic.label !== trafficTierLabel
            ? `${trafficTierLabel} (${traffic.label})`
            : trafficTierLabel,
        tone: "strong",
      },
      {
        label: "全球排名",
        value:
          traffic?.rank != null
            ? `${fmtTopRank(traffic.rank)} (#${traffic.rank.toLocaleString()})`
            : row.trafficRank != null
              ? `${fmtTopRank(row.trafficRank)} (#${row.trafficRank.toLocaleString()})`
              : "—",
      },
      {
        label: "24h 请求 / 成功率",
        value: `${fmtReqVol(traffic?.reqs24h ?? row.publicTelemetry?.perf24hReqs)}${
          traffic?.sr24h != null ? ` · ${traffic.sr24h}%` : ""
        }`,
      },
      {
        label: "站称周耗",
        value: fmtTokenVol(traffic?.weekTokens ?? row.publicTelemetry?.weekTokens),
      },
      {
        label: "域龄 / 同源站",
        value: `${
          traffic?.ageDays != null
            ? `${traffic.ageDays} 天`
            : row.domainAgeDays != null
              ? `${row.domainAgeDays} 天`
              : "—"
        }${clusterSize != null && clusterSize >= 2 ? ` · 同主 ${clusterSize} 站` : ""}`,
      },
    ],
  };

  // --- Dimension 2: Category-specific Authenticity & Core Spec ---
  let dim2: FrameworkDimensionCard;
  let dim2Pass = false;
  let dim2Fail = false;

  if (category === "text") {
    const sameFamily = isSameModelFamily(ad?.model, project.modelSlug, category);
    const hasProbe = Boolean(ad?.status && ad.status !== "untested");
    dim2Pass = ad?.status === "pass" && sameFamily;
    dim2Fail = ad?.status === "fail";

    let statusText = "待实测";
    let statusTone: FrameworkTone = "muted";
    if (ad?.status === "fail") {
      statusText = sameFamily ? "实锤降智 ✗" : "他模实锤降智 ✗";
      statusTone = "fail";
    } else if (ad?.status === "suspect") {
      statusText = sameFamily ? "疑似降智" : "他模疑似降智";
      statusTone = "warn";
    } else if (ad?.status === "pass") {
      statusText = sameFamily ? "满血通过 ✓" : "他模通过（参考）";
      statusTone = sameFamily ? "ok" : "warn";
    }

    dim2 = {
      index: 2,
      title: `2. ${familyLabel} 真伪与防降智`,
      statusText,
      statusTone,
      rows: [
        {
          label: "实测模型",
          value: ad?.model
            ? sameFamily
              ? ad.model
              : `${ad.model}（非本族）`
            : "—",
          mono: true,
          tone: hasProbe && !sameFamily ? "warn" : "strong",
          title: ad?.model || undefined,
        },
        {
          label: "回显模型",
          value: ad?.echoModel || "—",
          mono: true,
          tone: ad?.status === "fail" ? "fail" : undefined,
          title: ad?.echoModel || undefined,
        },
        {
          label: "深度思考耗量",
          value:
            ad?.rtLow != null || ad?.rtHigh != null
              ? `低 ${ad?.rtLow ?? "—"} → 高 ${ad?.rtHigh ?? "—"}`
              : "—",
        },
        {
          label: "推理题得分",
          value:
            ad?.iqPassed != null && ad?.iqTotal != null
              ? `${ad.iqPassed} / ${ad.iqTotal}`
              : "—",
        },
        {
          label: "来源与日期",
          value: [ad?.source, fmtProbeDate(ad?.probedAt)].filter(Boolean).join(" · ") || "—",
          tone: "muted",
        },
      ],
      footnote:
        ad?.reason ||
        (hasProbe && !sameFamily
          ? `注：以上为该站 ${ad?.model} 实测记录，${familyLabel} 仍需按本型号复核`
          : null),
    };
  } else if (category === "image") {
    const hasPx = Boolean(media?.imageActualPx);
    const sameImgFamily = isSameModelFamily(media?.imageModel, project.modelSlug, "image");
    // Only same-family target image probe counts as passed; cross-model fingerprint is reference-only
    dim2Pass = Boolean(hasPx && sameImgFamily);
    dim2 = {
      index: 2,
      title: `2. ${familyLabel} 真伪与出图像素`,
      statusText: dim2Pass
        ? `实测 ${media!.imageActualPx}`
        : hasPx
          ? `他模参考 ${media!.imageActualPx}`
          : "待生图实测",
      statusTone: dim2Pass ? "ok" : hasPx ? "warn" : "muted",
      rows: [
        {
          label: "匹配型号",
          value: row.rawModel || project.modelSlug,
          mono: true,
          tone: "strong",
        },
        {
          label: "实测出图像素",
          value: media?.imageActualPx || "待实测",
          tone: hasPx ? "ok" : "muted",
        },
        {
          label: "实测生图模型",
          value: media?.imageModel
            ? sameImgFamily
              ? media.imageModel
              : `${media.imageModel}（站内生图参考）`
            : "—",
          mono: Boolean(media?.imageModel),
          tone: media?.imageModel && !sameImgFamily ? "warn" : undefined,
        },
        {
          label: "实测出图耗时",
          value:
            media?.imageLatencyMs != null
              ? `${(media.imageLatencyMs / 1000).toFixed(1)}s`
              : mPerf?.latMs != null
                ? `${(mPerf.latMs / 1000).toFixed(1)}s（24h均值）`
                : "—",
        },
        {
          label: "缩水/同名拦截",
          value: "已排除非本代变体 ✓",
          tone: "ok",
        },
      ],
      footnote: hasPx && !sameImgFamily
        ? `注：该站已实测 ${media?.imageModel} 输出 ${media?.imageActualPx}；${familyLabel} 真实像素建议小额复核`
        : !hasPx
          ? `尚未实测该站 ${familyLabel} 实际输出分辨率与生图画质`
          : null,
    };
  } else {
    // Video category — 24h public telemetry is observational ONLY, never marks async video delivery green
    const hasLiveModelPerf = Boolean(mPerf && (mPerf.reqs ?? 0) > 0);
    dim2Pass = false;
    dim2Fail = Boolean(hasLiveModelPerf && mPerf!.sr < 50 && (mPerf!.reqs ?? 0) >= 5);
    dim2 = {
      index: 2,
      title: `2. ${familyLabel} 真伪与规格核验`,
      statusText: dim2Fail
        ? `24h 异常 (${mPerf!.sr}%)`
        : hasLiveModelPerf
          ? `24h 观测 ${mPerf!.sr}%（待成片实测）`
          : "待出片实测",
      statusTone: dim2Fail ? "fail" : "muted",
      rows: [
        {
          label: "匹配型号",
          value: row.rawModel || project.modelSlug,
          mono: true,
          tone: "strong",
        },
        {
          label: "降配混入拦截",
          value: "已排除 flash/fast/lite ✓",
          tone: "ok",
        },
        {
          label: "24h 模型实况",
          value: mPerf
            ? `${mPerf.sr}%${mPerf.reqs ? ` · ${fmtReqVol(mPerf.reqs).replace("次/天", "次")}` : ""}`
            : "暂无24h观测",
          tone: mPerf ? (mPerf.sr >= 85 ? "ok" : mPerf.sr < 50 ? "fail" : "warn") : "muted",
        },
        {
          label: "实测成片规格",
          value: "待小额实测（分辨率/时长）",
          tone: "muted",
        },
        {
          label: "目标分组",
          value: row.group || "default",
          mono: true,
        },
      ],
    };
  }

  // --- Dimension 3: Billing, Rate Integrity & Refund ---
  const billFail = bill?.status === "fail" || bill?.errorStillCharged === true || row.billVerdict === "FAIL";
  const billPass = !billFail && (bill?.status === "pass" || row.billVerdict === "PASS");
  const rateText =
    row.walletRate != null
      ? `¥${row.walletRate}=$1${fmtRateGradeZh(row.rateGrade) ? `（${fmtRateGradeZh(row.rateGrade)}）` : ""}`
      : "汇率待核";

  let dim3: FrameworkDimensionCard;
  if (category === "text") {
    const ctx16k = fmtBool(bill?.context16kOk);
    const toolCall = fmtBool(bill?.toolCallOk);
    const cacheHit = fmtBool(bill?.promptCacheHit, "命中 ✓", "未命中");
    dim3 = {
      index: 3,
      title: "3. 账单对账与长文能力",
      statusText: billPass ? "账单一致 ✓" : billFail ? "扣费异常 ✗" : "待实测",
      statusTone: billPass ? "ok" : billFail ? "fail" : "muted",
      rows: [
        {
          label: "实测扣费倍率",
          value: bill?.ratio != null ? fmtBillingRatio(bill.ratio) : "未测",
          tone: bill?.status === "fail" ? "fail" : bill?.status === "pass" ? "ok" : "muted",
        },
        {
          label: "报错是否扣费",
          value:
            bill?.errorStillCharged === true
              ? "⚠ 报错仍扣钱"
              : bill?.errorStillCharged === false
                ? "不扣费 ✓"
                : "未测",
          tone: bill?.errorStillCharged === true ? "fail" : bill?.errorStillCharged === false ? "ok" : "muted",
        },
        { label: "16K 长文", value: ctx16k.text, tone: ctx16k.tone },
        { label: "工具调用", value: toolCall.text, tone: toolCall.tone },
        { label: "提示词缓存", value: cacheHit.text, tone: cacheHit.tone },
        ...(bill?.probedAt ? [{ label: "实测日期", value: fmtProbeDate(bill.probedAt), tone: "muted" as const }] : []),
      ],
    };
  } else {
    const unitTag = row.kind === "call" ? `按次 ¥${row.effectiveUnitCny ?? "?"}${project.unitLabel.replace("元/", "/")}` : `按量 ¥${row.effectiveUnitCny ?? "?"}/M`;
    const isMediaRefundLabel = category === "video" ? "失败任务退费" : "报错是否扣费";
    dim3 = {
      index: 3,
      title: category === "video" ? "3. 按次计费与失败退费" : "3. 按次计费与退费核验",
      statusText: billPass ? "计费核实 ✓" : billFail ? "扣费异常 ✗" : "待对账",
      statusTone: billPass ? "ok" : billFail ? "fail" : "muted",
      rows: [
        {
          label: "核定单价",
          value: unitTag,
          tone: "strong",
        },
        {
          label: "充值汇率核验",
          value: rateText,
          tone: row.rateGrade?.startsWith("L-A") || row.rateGrade?.startsWith("L-B") ? "ok" : "muted",
        },
        {
          label: "站内实测扣费倍率",
          value: bill?.ratio != null ? fmtBillingRatio(bill.ratio) : "未测",
          tone: bill?.status === "fail" ? "fail" : bill?.status === "pass" ? "ok" : "muted",
        },
        {
          label: isMediaRefundLabel,
          value:
            bill?.errorStillCharged === true
              ? "⚠ 报错仍扣钱"
              : bill?.errorStillCharged === false
                ? "报错不扣费 ✓"
                : "待实测",
          tone: bill?.errorStillCharged === true ? "fail" : bill?.errorStillCharged === false ? "ok" : "muted",
        },
        {
          label: "试充三单对账",
          value: row.billVerdict
            ? `${row.billVerdict}${row.billDriftPct != null ? `（漂移 ${row.billDriftPct}%）` : ""}`
            : "待试充核对",
          tone: row.billVerdict === "PASS" ? "ok" : row.billVerdict === "FAIL" ? "fail" : "muted",
        },
      ],
    };
  }

  // --- Dimension 4: Concurrency, Throughput & Latency ---
  // Public 24h telemetry never substitutes for real concurrency/stress probes
  const stressPass = st?.status === "pass";
  const stressFail = st?.status === "fail";

  let dim4: FrameworkDimensionCard;
  if (category === "text") {
    dim4 = {
      index: 4,
      title: "4. 阶梯并发与实测吞吐",
      statusText: st?.status === "pass" ? "压测通过 ✓" : st?.status === "fail" ? "并发受限 ✗" : "待压测",
      statusTone: st?.status === "pass" ? "ok" : st?.status === "fail" ? "fail" : "muted",
      rows: [
        {
          label: "最高通过 / 测试并发",
          value:
            st?.maxConcurrencyPassed != null || st?.maxConcurrencyTested != null
              ? `${st?.maxConcurrencyPassed ?? "—"} / ${st?.maxConcurrencyTested ?? "—"} 路`
              : "未测",
          tone: "strong",
        },
        {
          label: "429 限流拐点",
          value: st?.rateLimit429At != null ? `${st.rateLimit429At} 路触发 429` : "未触发 / 未测",
          tone: st?.rateLimit429At != null ? "fail" : "muted",
        },
        {
          label: "峰值 TPM / 聚合 TPS",
          value: `${fmtTpm(st?.measuredTpm)}${st?.measuredAggTps != null ? ` · ${st.measuredAggTps} TPS` : ""}`,
          tone: "strong",
        },
        {
          label: "P50 / P95 / 首字耗时",
          value:
            st?.p50Ms != null || st?.p95Ms != null || st?.ttftP50Ms != null
              ? `${st?.p50Ms ?? "—"}ms / ${st?.p95Ms ?? "—"}ms / ${st?.ttftP50Ms ?? "—"}ms`
              : "—",
        },
        {
          label: "后台并发 / 通道数",
          value:
            st?.l1Concurrency != null || st?.channelMonitorCount != null
              ? `${st?.l1Concurrency ?? "—"} 路 · ${st?.channelMonitorCount ?? "—"} 通道`
              : "—",
        },
      ],
    };
  } else {
    const mediaLatText =
      category === "image" && media?.imageLatencyMs != null
        ? `${(media.imageLatencyMs / 1000).toFixed(1)}s（实测出图）`
        : mPerf?.latMs != null
          ? `${(mPerf.latMs / 1000).toFixed(1)}s（24h均耗）`
          : st?.p50Ms != null
            ? `${st.p50Ms}ms（全站P50）`
            : "—";
    dim4 = {
      index: 4,
      title: category === "image" ? "4. 并发与出图响应" : "4. 队列并发与出片耗时",
      statusText:
        st?.status === "fail"
          ? "并发受限 ✗"
          : stressPass
            ? "响应正常 ✓"
            : "待并发实测",
      statusTone: st?.status === "fail" ? "fail" : stressPass ? "ok" : "muted",
      rows: [
        {
          label: "24h 模型实况",
          value: mPerf
            ? `${mPerf.sr}%${mPerf.reqs ? ` · ${fmtReqVol(mPerf.reqs).replace("次/天", "次")}` : ""}`
            : "暂无实况",
          tone: mPerf ? (mPerf.sr >= 90 ? "ok" : mPerf.sr < 60 ? "fail" : "warn") : "muted",
        },
        {
          label: category === "image" ? "出图响应耗时" : "出片/任务耗时",
          value: mediaLatText,
          tone: "strong",
        },
        {
          label: "全站实测并发",
          value:
            st?.maxConcurrencyPassed != null
              ? `${st.maxConcurrencyPassed} / ${st.maxConcurrencyTested ?? st.maxConcurrencyPassed} 路`
              : "待测",
        },
        {
          label: "429 限流拐点",
          value: st?.rateLimit429At != null ? `${st.rateLimit429At} 路触发 429` : "未触发 / 未测",
          tone: st?.rateLimit429At != null ? "fail" : "muted",
        },
        {
          label: "后台并发 / 通道数",
          value:
            st?.l1Concurrency != null || st?.channelMonitorCount != null
              ? `${st?.l1Concurrency ?? "—"} 路 · ${st?.channelMonitorCount ?? "—"} 通道`
              : "—",
        },
      ],
    };
  }

  // --- Dimension 5: 稳定性与调价史 (Shared standard across all 3 categories) ---
  const stabPass = stab?.status === "pass";
  const stabFail = stab?.status === "fail";
  const dim5: FrameworkDimensionCard = {
    index: 5,
    title: "5. 稳定性与调价史",
    statusText:
      stab?.status === "pass"
        ? "稳定 ✓"
        : stab?.status === "fail"
          ? "不稳定 ✗"
          : stab?.status === "warn"
            ? "波动关注"
            : "待测",
    statusTone:
      stab?.status === "pass"
        ? "ok"
        : stab?.status === "fail"
          ? "fail"
          : stab?.status === "warn"
            ? "warn"
            : "muted",
    rows: [
      {
        label: "30 天可达率",
        value:
          stab?.uptime30d != null
            ? `${stab.uptime30d}%`
            : row.uptime30d != null
              ? `${row.uptime30d}%`
              : "—",
        tone: "strong",
      },
      {
        label: "晚高峰 (20–24点)",
        value:
          peakRate != null
            ? `${peakRate}%${stab?.peakMedianMs != null ? ` · ${stab.peakMedianMs}ms` : ""}${
                stab?.peakDropPct != null ? ` (降${stab.peakDropPct}%)` : ""
              }`
            : "未测",
        tone:
          peakRate != null && peakRate >= 98
            ? "ok"
            : peakRate != null && peakRate < 90
              ? "warn"
              : "strong",
      },
      {
        label: "24h 成功率",
        value:
          stab?.sr24h != null
            ? `${stab.sr24h}%`
            : row.publicTelemetry?.perf24hSr != null
              ? `${row.publicTelemetry.perf24hSr}%`
              : "—",
      },
      {
        label: "独立状态页 24h",
        value:
          stab?.statusPage24h != null
            ? `${stab.statusPage24h}%`
            : row.publicTelemetry?.uptimeKuma
              ? "已接状态监控"
              : "—",
      },
      {
        label: "90 天涨价次数",
        value: priceHikes90d != null ? `${priceHikes90d} 次` : "—",
        tone: priceHikes90d != null && priceHikes90d > 0 ? "warn" : undefined,
      },
    ],
  };

  // --- Standard 4-Tier Funnel (category-aware, zero cross-category pollution) ---
  const t0Done = Boolean(ver?.layers?.t0?.done || traffic || stab || row.uptime30d != null);
  const t1Done = Boolean(
    ver?.layers?.t1?.done ||
      row.loggedIn ||
      row.testKeyReady ||
      row.rateGrade?.startsWith("L-A") ||
      row.rateGrade?.startsWith("L-B"),
  );
  const t2Done =
    category === "text"
      ? Boolean(
          ver?.layers?.t2?.done ||
            (ad?.status && ad.status !== "untested") ||
            st?.measuredTpm != null ||
            st?.maxConcurrencyPassed != null ||
            bill?.ratio != null,
        )
      : category === "image"
        ? Boolean(dim2Pass || bill?.ratio != null)
        : Boolean(bill?.ratio != null);
  // T3 strictly requires real paid recharge evidence (never manual stage labels)
  const t3Done = Boolean(ver?.layers?.t3?.done || (pv?.topupCny != null && pv.topupCny > 0));

  const effectiveTier: "T0" | "T1" | "T2" | "T3" | "T4" =
    t3Done
      ? "T3"
      : t2Done
        ? "T2"
        : t1Done
          ? "T1"
          : "T0";

  const tiers: FrameworkTierStep[] = [
    {
      key: "t0",
      label: "公开基线",
      done: t0Done,
      summary: ver?.layers?.t0?.summary || (t0Done ? "已完成体量与稳定性观测" : "待采集公开基线"),
    },
    {
      key: "t1",
      label: "后台核验",
      done: t1Done,
      summary: t1Done
        ? `已核汇率/后台（${rateText}）`
        : "待登录核验真实充值汇率、起充与支付方式",
    },
    {
      key: "t2",
      label: "实压验真",
      done: t2Done,
      summary:
        category === "text"
          ? ver?.layers?.t2?.summary || (t2Done ? "已完成防降智/并发/扣费实测" : `待实测 ${familyLabel} 防降智与阶梯并发`)
          : category === "image"
            ? media?.imageActualPx
              ? `已实测出图 ${media.imageActualPx}`
              : `待实测 ${familyLabel} 实际出图像素与按次扣费`
            : t2Done
              ? "已完成接口与扣费核对"
              : `待实测 ${familyLabel} 成片任务与失败退费`,
    },
    {
      key: "t3",
      label: "实充深测",
      done: t3Done,
      summary:
        category === "text"
          ? ver?.layers?.t3?.summary || (t3Done ? "已完成实充汇率与32K/缓存核验" : "待小额试充核验到账汇率与持续并发")
          : t3Done
            ? "已完成试充三单对账"
            : "待小额试充核验实到汇率与三单漂移",
    },
  ];

  // --- Category-accurate Passed / Failed Gates & Headline / Blindspots / Next Action ---
  const passedLabels: string[] = [];
  const failedLabels: string[] = [];
  if (trafficPass) passedLabels.push("体量");
  if (dim2Pass) passedLabels.push(category === "text" ? "防降智" : category === "image" ? "出图像素" : "型号在线");
  if (dim2Fail) failedLabels.push(category === "text" ? "防降智" : category === "image" ? "生图异常" : "出片异常");
  if (billPass) passedLabels.push("账单");
  if (billFail) failedLabels.push("账单");
  if (stressPass) passedLabels.push(category === "text" ? "并发" : "响应");
  if (stressFail) failedLabels.push("并发");
  if (stabPass) passedLabels.push("稳定");
  if (stabFail) failedLabels.push("稳定");
  if (hasContact) passedLabels.push("商务直连");

  const score = passedLabels.length;
  const maxScore = 6;
  const hasVeto =
    (category === "text" && deliv?.verdict === "veto_rejected") ||
    billFail ||
    (category === "text" && ad?.status === "fail");
  const hasActiveVerifyPass = dim2Pass || stressPass || (t3Done && billPass);
  const verdict: StandardProcurementDossier["verdict"] = hasVeto
    ? "veto_rejected"
    : score >= 4 && stabPass && hasActiveVerifyPass && !dim2Fail && !billFail && !stressFail
      ? "enterprise_ready"
      : score > 0
        ? "partial_verified"
        : "untested";

  // Build honest category-specific headline, blindspots, and next action
  let headline: string;
  let blindspots: string[];
  let nextAction: string;
  const nextCostCny =
    row.minTopupCny != null && row.minTopupCny > 0
      ? row.minTopupCny
      : ver?.nextCostCny != null && ver.nextCostCny > 0
        ? ver.nextCostCny
        : 10;

  if (category === "text") {
    const rawBlinds = (ver?.blindspots ?? []).map((x) => x.trim()).filter(Boolean);
    const sameFam = isSameModelFamily(ad?.model, project.modelSlug, "text");
    blindspots = [...rawBlinds];
    if (ad?.status === "pass" && !sameFam && !blindspots.some((b) => b.includes(familyLabel))) {
      blindspots.unshift(`未测 ${familyLabel}（现仅含 ${ad.model} 记录）`);
    }
    headline =
      ver?.headline ||
      `${trafficTierLabel !== "未测" ? `${trafficTierLabel}站` : "候选站"}${
        peakRate != null ? `（晚高峰 ${peakRate}%）` : ""
      }，当前处于「${tiers.find((t) => t.key === effectiveTier.toLowerCase())?.label ?? "公开基线"}」阶段`;
    nextAction =
      ver?.nextAction ||
      (t1Done
        ? `用测试 Key 跑 ${familyLabel} 防降智与阶梯并发压测`
        : "先登录核验实付汇率、支付方式并生成测试 Key");
  } else if (category === "image") {
    blindspots = [];
    if (!t1Done) blindspots.push("未核实付汇率与起充门槛");
    if (!media?.imageActualPx) blindspots.push(`未实测 ${familyLabel} 输出像素防缩水`);
    if (bill?.status !== "pass" && row.billVerdict !== "PASS") blindspots.push("未核验单张实扣与报错退费");
    if (!t3Done) blindspots.push("未完成试充三单对账");
    headline = `${trafficTierLabel !== "未测" ? `${trafficTierLabel}站` : "候选站"}${
      peakRate != null ? `（晚高峰 ${peakRate}%）` : ""
    }${
      media?.imageActualPx
        ? `，已实测出图 ${media.imageActualPx}`
        : t1Done
          ? `，已完成后台核价，待实测 ${familyLabel} 出图像素与扣费`
          : `，仅完成公开基线观测，待核验实付汇率与 ${familyLabel} 出图规格`
    }`;
    nextAction = !t1Done
      ? "站内开窗核对充值汇率、最低起充与生图分组价格"
      : !media?.imageActualPx
        ? `用测试 Key 试跑 1 张 ${familyLabel} 核对实际分辨率与扣费`
        : !t3Done
          ? `小额试充验证实到汇率与三单漂移`
          : "已具备图片渠道接入条件，可配置为主力/热备";
  } else {
    // Video
    blindspots = [];
    if (!t1Done) blindspots.push("未核实付汇率与起充门槛");
    blindspots.push(`未实测 ${familyLabel} 成片分辨率与时长`);
    if (bill?.errorStillCharged == null) blindspots.push("未核验视频失败任务是否全额退费");
    if (!t3Done) blindspots.push("未完成试充三单对账");
    headline = `${trafficTierLabel !== "未测" ? `${trafficTierLabel}站` : "候选站"}${
      peakRate != null ? `（晚高峰 ${peakRate}%）` : ""
    }${
      mPerf
        ? `，近 24h 模型实况 ${mPerf.sr}%`
        : ""
    }，${
      t1Done
        ? `已完成后台核价，待实测 ${familyLabel} 出片与失败退费`
        : `仅完成公开基线观测，待登录核验汇率与 ${familyLabel} 视频通道`
    }`;
    nextAction = !t1Done
      ? "站内开窗核对实付汇率、支付方式与视频任务分组"
      : !t3Done
        ? `小额试充跑 1 条 ${familyLabel} 短片，核对真实型号、实扣与失败退费`
        : "已完成视频链路核验，可配置为主力/热备";
  }

  return {
    category,
    categoryTitle,
    familyLabel,
    familyKey,
    effectiveTier,
    passedLabels,
    failedLabels,
    score,
    maxScore,
    verdict,
    headline,
    blindspots,
    nextAction,
    nextCostCny: t3Done ? null : nextCostCny,
    clusterSize,
    isClusterPrimary,
    tiers,
    dimensions: [dim1, dim2, dim3, dim4, dim5],
  };
}
