import { z } from "zod";

export const VERIFY_TIERS = ["l0", "l1", "l2", "l3", "l4"] as const;
export type VerifyTierId = (typeof VERIFY_TIERS)[number];

export const EXECUTABLE_SYNC_TIERS = ["l0", "l1", "l2", "l3"] as const;
export type ExecutableVerifyTierId = (typeof EXECUTABLE_SYNC_TIERS)[number];

export const VERIFY_PROTOCOLS = ["auto", "openai", "openai-response", "anthropic", "gemini"] as const;
export type VerifyProtocol = (typeof VERIFY_PROTOCOLS)[number];

export const VERIFY_SUITE_CHECK_IDS = [
  "routing",
  "fingerprint",
  "thinking",
  "tool",
  "cache",
  "iq_trace",
  "iq_logic",
  "iq_constraints",
  "context_hop",
  "billing_audit",
] as const;
export type VerifySuiteCheckId = (typeof VERIFY_SUITE_CHECK_IDS)[number];

export const EDGE_L3_CONTEXT_BOUNDS = {
  min: 4000,
  def: 8000,
  max: 16000,
} as const;

export type FinalVerifyVerdict = "PASS" | "PARTIAL" | "FAIL" | "SUSPECTED_CHEATING";

export interface BillingAuditV2 {
  probed: boolean;
  declaredFxCny: number | null;
  actualFxCny: number | null;
  billingDeviationPct: number | null;
  balanceBefore: number | null;
  balanceAfter: number | null;
  tokensBilled: number | null;
  note: string;
}

export interface VerifyCheckReceiptV2 {
  id: VerifySuiteCheckId;
  title: string;
  benchmarkBasis: string;
  tier: ExecutableVerifyTierId;
  status: "pass" | "warn" | "fail" | "skipped";
  score: number | null;
  maxScore: number;
  elapsedMs: number;
  httpStatus: number;
  returnedModel: string | null;
  ttftMs?: number | null;
  tps?: number | null;
  cacheReadTokens?: number | null;
  cacheCreationTokens?: number | null;
  promptTokens?: number | null;
  negativeCheckPassed?: boolean | null;
  detail: string;
}

export interface ReportSignatureBlock {
  alg: "hmac-sha256" | "ed25519" | "none";
  keyId: string;
  sigPrefix: string;
  value: string;
}

export interface VerifyReportV2 {
  reportId: string;
  schemaVersion: "2.0";
  stationDomain: string;
  model: string;
  canonicalModel: string;
  canonicalGroup: string;
  protocol: Exclude<VerifyProtocol, "auto">;
  tier: ExecutableVerifyTierId;
  testMode: "byok" | "platform_blind";
  authoritativeLevel: "A" | "B";
  promptSeed: string;
  seedCommitment: string;
  modelFingerprint: string;
  timeBucket: string;
  testedAt: string;
  ttlHours: number;
  ttlExpiresAt: string;
  finalVerdict: FinalVerifyVerdict;
  authScore: number;
  iqScore: number;
  overallScore: number;
  nonCompensatoryFailReason: string | null;
  ttftP50Ms: number | null;
  ttftP95Ms: number | null;
  tpsMedian: number | null;
  actualFxCny: number | null;
  billingDeviationPct: number | null;
  billingAudit: BillingAuditV2;
  checks: VerifyCheckReceiptV2[];
  isPublicPool: boolean;
  poolKey: string;
  keyHashPrefix: string;
  signature: ReportSignatureBlock;
  signedBy: "relayprice-platform";
}

export interface VerifyTierSpec {
  id: VerifyTierId;
  name: string;
  tagline: string;
  benchmarkStack: string[];
  checks: VerifySuiteCheckId[];
  executionMode: "worker_sync" | "phase2_async_runner";
  availableNow: boolean;
  etaText: string;
  estimatedByokCostCny: number;
  estimatedHostedPriceCny: number;
  commonsReusePriceCny: number;
  accessLabel: string;
}

export const VERIFY_TIER_SPECS: readonly VerifyTierSpec[] = [
  {
    id: "l0",
    name: "L0 · 路由与目录对齐",
    tagline: "核查 `/v1/models` 目录声称、模型别名映射与列表虚构异常",
    benchmarkStack: ["OpenAI/Anthropic Spec", "RelayPrice `/v1/models` 路由对齐"],
    checks: ["routing"],
    executionMode: "worker_sync",
    availableNow: true,
    etaText: "1–3s",
    estimatedByokCostCny: 0,
    estimatedHostedPriceCny: 0,
    commonsReusePriceCny: 0,
    accessLabel: "永久免费开放",
  },
  {
    id: "l1",
    name: "L1 · 延迟分布与签名防伪基准",
    tagline: "2 次采样流式 TTFT/TPS P50/P95 + Mulberry32 动态微算指纹 + Anthropic Thinking 签名正反篡改负测",
    benchmarkStack: ["Mulberry32 PRNG", "Anthropic Thinking Signature 负测"],
    checks: ["routing", "fingerprint", "thinking"],
    executionMode: "worker_sync",
    availableNow: true,
    etaText: "4–12s",
    estimatedByokCostCny: 0,
    estimatedHostedPriceCny: 0,
    commonsReusePriceCny: 0,
    accessLabel: "永久免费开放",
  },
  {
    id: "l2",
    name: "L2 · 开源多维真伪全检",
    tagline: "IFEval 约束 + 动态 Typed Tool + 2-turn 前缀缓存 + 6 步状态机 + 4×3 唯一解逻辑 + 可选余额差分汇率审计",
    benchmarkStack: ["IFEval Verifiable Constraints", "BFCL Typed Tool 变体", "Prompt Cache 命中核验", "SAT 唯一解逻辑"],
    checks: ["routing", "fingerprint", "thinking", "tool", "cache", "iq_trace", "iq_logic", "iq_constraints", "billing_audit"],
    executionMode: "worker_sync",
    availableNow: true,
    etaText: "10–25s",
    estimatedByokCostCny: 0,
    estimatedHostedPriceCny: 3.0,
    commonsReusePriceCny: 0.6,
    accessLabel: "BYOK 现场免费试跑 · 托管直测含复用池优惠",
  },
  {
    id: "l3",
    name: "L3 · 长上下文多跳与防截断",
    tagline: "在 Edge 安全窗口（4k–16k token）内运行 RULER 3-hop 指针追踪，排查静默缩水窗口与注意力衰减",
    benchmarkStack: ["RULER Multi-Hop NIAH (4k–16k)", "L2 全套非补偿门禁"],
    checks: ["routing", "fingerprint", "thinking", "tool", "cache", "iq_trace", "iq_logic", "iq_constraints", "context_hop", "billing_audit"],
    executionMode: "worker_sync",
    availableNow: true,
    etaText: "15–28s",
    estimatedByokCostCny: 0,
    estimatedHostedPriceCny: 8.0,
    commonsReusePriceCny: 1.5,
    accessLabel: "算力包深度层级（Phase 1 已接通 Edge 安全上限）",
  },
  {
    id: "l4",
    name: "L4 · 企业级并发压测与官方真身对照",
    tagline: "10 路并发突刺降级检测 + 独立 Python 代码执行沙盒（EvalPlus/LiveCodeBench）+ 官方直连 Reference Oracle 行为差分",
    benchmarkStack: ["Reference Oracle 5维差分", "EvalPlus / LiveCodeBench 隔离沙盒", "10x Burst 429 抖动"],
    checks: ["routing", "fingerprint", "thinking", "tool", "cache", "iq_trace", "iq_logic", "iq_constraints", "context_hop", "billing_audit"],
    executionMode: "phase2_async_runner",
    availableNow: false,
    etaText: "5–15min（Phase 2 异步队列）",
    estimatedByokCostCny: 15.0,
    estimatedHostedPriceCny: 28.0,
    commonsReusePriceCny: 4.5,
    accessLabel: "Phase 2 异步 Runner 队列上线",
  },
];

export interface VerifyPackageSpec {
  id: "free" | "personal_pack" | "geek_pack" | "enterprise_pack";
  name: string;
  monthlyPriceCny: number;
  includedCreditsCny: number;
  reusePullDiscountText: string;
  firstTestShareSubsidyPct: number;
  maxReportTier: VerifyTierId;
  selfOpOffsetRatio: number;
  sentinelRule: string;
  highlights: string[];
  phaseStatus: "live_preview" | "phase2_billing";
}

export const VERIFY_PACKAGE_SPECS: readonly VerifyPackageSpec[] = [
  {
    id: "free",
    name: "免费基础档（守四铁律）",
    monthlyPriceCny: 0,
    includedCreditsCny: 0,
    reusePullDiscountText: "公开榜单历史结论免费看；BYOK 现场验真不设门槛",
    firstTestShareSubsidyPct: 0,
    maxReportTier: "l2",
    selfOpOffsetRatio: 0,
    sentinelRule: "公共巡检聚合展示",
    highlights: ["L0/L1 永久免费不限量", "BYOK 现场 L2 8 项防降智验真", "复用池摘要只读预览"],
    phaseStatus: "live_preview",
  },
  {
    id: "personal_pack",
    name: "个人验真算力包",
    monthlyPriceCny: 39,
    includedCreditsCny: 48,
    reusePullDiscountText: "调阅 24h 新鲜复用池报告享 2 折算力点结算",
    firstTestShareSubsidyPct: 20,
    maxReportTier: "l3",
    selfOpOffsetRatio: 0.5,
    sentinelRule: "每周 1 次自选站 L1 定向巡检（Phase 2 生效）",
    highlights: ["包含 ¥48 折扣测试算力金（约 8.1 折充赠）", "调阅同组复用报告大幅省去站点起充试错费", "首测授权脱敏入池享 20% 算力分摊折让", "未消耗预付测试余款可按 1:0.5 折算用于自营 API 调用"],
    phaseStatus: "phase2_billing",
  },
  {
    id: "geek_pack",
    name: "高频极客算力包",
    monthlyPriceCny: 99,
    includedCreditsCny: 135,
    reusePullDiscountText: "调阅复用池享 1.5 折；托管盲测池不限站点起充垫付",
    firstTestShareSubsidyPct: 25,
    maxReportTier: "l3",
    selfOpOffsetRatio: 0.7,
    sentinelRule: "每日 L1 + 异常波动自动触发 L2 复核（Phase 2 生效）",
    highlights: ["包含 ¥135 折扣测试算力金（约 7.3 折）", "解锁平台托管盲测账号直测，零账号开测热门中转", "众测入池报告每次被复用分摊（上限 ≤ 首测实付 80%）", "未消耗余款可按 1:0.7 折算至自营按量调用"],
    phaseStatus: "phase2_billing",
  },
  {
    id: "enterprise_pack",
    name: "企业采购合规质检包",
    monthlyPriceCny: 499,
    includedCreditsCny: 720,
    reusePullDiscountText: "全站复用池无限次调阅 + 对公采购增值税开票冲抵",
    firstTestShareSubsidyPct: 25,
    maxReportTier: "l4",
    selfOpOffsetRatio: 0.9,
    sentinelRule: "按小时轮询 L1 + 每日 L2 + 异常触发 L4 Oracle 核查（Phase 2 生效）",
    highlights: ["包含 ¥720 算力金（约 6.9 折）及 L4 Reference Oracle 5 维对照", "支持批量 Key 矩阵体检与可验真签章归档报告导出", "未消耗预付余款按 1:0.9 冲抵对公 API 采购款"],
    phaseStatus: "phase2_billing",
  },
];

const PREFIX_BRACKET_RE = /^\s*(?:\[[^\]]{1,24}\]|【[^】]{1,24}】|\([^)]{1,24}\)|（[^）]{1,24}）)\s*/g;
const DATE_SUFFIX_RE = /(?:-\d{8}|-\d{4}-\d{2}-\d{2}|-latest|-preview)$/i;

/** Canonical model normalizer used by both reporting & reuse-pool cache keys. */
export function normalizeCanonicalModel(raw: string | null | undefined): string {
  let s = String(raw || "").trim().toLowerCase();
  if (!s) return "unknown";
  s = s.replace(PREFIX_BRACKET_RE, "").trim();
  if (s.includes("/")) {
    const tail = s.split("/").filter(Boolean).pop();
    if (tail) s = tail;
  }
  s = s.replace(/\s+/g, "-").replace(/_/g, "-");
  // Strip pure date snapshots while preserving model families like 3.5 / 4.1 / 5-5.
  s = s.replace(DATE_SUFFIX_RE, "");
  // Canonicalize reversed Claude naming variants (e.g. sonnet-5-5 -> claude-sonnet-5-5).
  if (/^(sonnet|opus|haiku|fable)-[\d.-]+$/.test(s)) {
    s = `claude-${s}`;
  }
  if (/^claude-(\d+(?:-\d+)?)-(sonnet|opus|haiku)$/.test(s)) {
    const m = /^claude-(\d+(?:-\d+)?)-(sonnet|opus|haiku)$/.exec(s);
    if (m) s = `claude-${m[2]}-${m[1]}`;
  }
  return s || "unknown";
}

export function normalizeCanonicalGroup(raw: string | null | undefined): string {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-");
  return s || "default";
}

export function computeHourBucketIso(date = new Date(), bucketHours = 24): string {
  const msPerBucket = bucketHours * 3600 * 1000;
  const floored = Math.floor(date.getTime() / msPerBucket) * msPerBucket;
  return `${new Date(floored).toISOString().slice(0, 13)}:00Z/PT${bucketHours}H`;
}

export const VerifySuiteRequestSchema = z.object({
  baseUrl: z.string().trim().min(4).max(300),
  apiKey: z.string().trim().min(6).max(256),
  model: z.string().trim().min(1).max(120).default("claude-sonnet-5-5"),
  protocol: z.enum(VERIFY_PROTOCOLS).default("auto"),
  tier: z.enum(EXECUTABLE_SYNC_TIERS).default("l2"),
  seed: z.number().int().min(1).max(0xffffffff).optional(),
  contextTokens: z
    .number()
    .int()
    .min(EDGE_L3_CONTEXT_BOUNDS.min)
    .max(EDGE_L3_CONTEXT_BOUNDS.max)
    .default(EDGE_L3_CONTEXT_BOUNDS.def),
  declaredFxCny: z.number().positive().max(100).optional(),
  balanceProbeUrl: z.string().trim().max(300).optional(),
  sessionCredential: z.string().trim().max(2048).optional(),
  canonicalGroup: z.string().trim().max(64).default("default"),
  stationDomain: z.string().trim().max(253).optional(),
  publishToCommons: z.boolean().default(false),
});
export type VerifySuiteRequest = z.infer<typeof VerifySuiteRequestSchema>;

export interface VerifyCommonsEntry {
  poolKey: string;
  reportId: string;
  stationDomain: string;
  model: string;
  canonicalModel: string;
  canonicalGroup: string;
  protocol: string;
  tier: ExecutableVerifyTierId;
  testMode: "byok" | "platform_blind";
  authoritativeLevel: "A" | "B";
  finalVerdict: FinalVerifyVerdict;
  authScore: number;
  iqScore: number;
  overallScore: number;
  ttftP50Ms: number | null;
  tpsMedian: number | null;
  actualFxCny: number | null;
  billingDeviationPct: number | null;
  promptSeed: string;
  testedAt: string;
  ttlExpiresAt: string;
  reuseCount: number;
  signatureValid: boolean;
  riskBoundaryNote: string;
}

export interface VerifySuiteResponse {
  ok: boolean;
  report: VerifyReportV2;
  commonsPublished: boolean;
  commonsMatchedCount: number;
  existingCommonsEntry: VerifyCommonsEntry | null;
  error?: string;
}
