import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  FlaskConical,
  Info,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  Mail,
  Scale,
  ShieldCheck,
  Sliders,
  Wrench,
} from "lucide-react";
import {
  PRICE_ZONE_META,
  SELF_OPERATED_PROFILES,
  formatRelativeTime,
  type PriceZone,
} from "@relay/shared";
import {
  fetchPublicGovernance,
  fetchRateAuditLog,
  type GovernanceLogAction,
} from "../lib/api";

const APPEAL_EMAIL = "submit@agentied.work";

const FOUR_IRON_LAWS: Array<{
  num: string;
  benchmark: string;
  title: string;
  detail: string;
  proofLink?: { href: string; label: string };
}> = [
  {
    num: "铁律 1",
    benchmark: "学 OpenRouter",
    title: "同尺排名 + 第三方直达链接权重对等永不撤",
    detail:
      "平台自营通道与全网所有第三方中转站共享完全一致的探活、实测与排序标尺（0% 身份加权）。全站任何模型行内的第三方直达官网/开窗入口与 自营 API 入口永久保持对等视觉与交互权重，绝不撤除、折叠或弱化第三方外跳链接。",
    proofLink: { href: "/", label: "查看全市场实时同尺榜 →" },
  },
  {
    num: "铁律 2",
    benchmark: "学 Costco",
    title: "官方试运行通道计费与公开报价档案同源可核对",
    detail:
      "官方试运行通道（agentied.top，当前仅保留已跑通的 DeepSeek 1:1 人民币按量线路）杜绝隐藏倍率与模糊汇率换算，实时价表与扣费配置同源，调价记录公开可查。",
    proofLink: { href: "/api", label: "查看官方试运行通道说明 →" },
  },
  {
    num: "铁律 3",
    benchmark: "学 Wirecutter",
    title: "全部实测数据对未注册用户永久 100% 免费，拿完去第三方零阻拦",
    detail:
      "P50/P95 延迟、并发与在线率、最低起充门槛、模型级实测回执、L1 免费实测沙盒与「10 秒配置中心」永久对未注册用户 100% 免费开放。用户拿完数据直接前往任意第三方官网自购零阻拦、零弹窗挽留。",
    proofLink: { href: "/playground", label: "免注册试用 L1 实测沙盒 →" },
  },
  {
    num: "铁律 4",
    benchmark: "数据独立",
    title: "榜单数据侧与营收 KPI 物理隔离 + 历史榜单可追溯",
    detail:
      "行情抓取、三层严选池分层、自然排序公式与模型实测探针与 自营 API 及商业合作营收 KPI 物理隔离，绝不为短期转化率微调自然排序；所有治理动作、标黑与规则调整写入公开审计日志并保留历史追溯。",
    proofLink: { href: "#audit-log", label: "查看实时公开审计日志 ↓" },
  },
];

const CURATION_TIER_RULES: Array<{
  tier: string;
  code: string;
  badgeCls: string;
  criteria: string[];
  signals: string;
  treatment: string;
}> = [
  {
    tier: "Tier 1 · 平台检验严选池",
    code: "tier1_verified",
    badgeCls:
      "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
    criteria: [
      "满足「本模型已独立实测（model_verified 且非异常/降智）」或「站级 L2+/L4+ 实测 + 30 天在线 ≥ 97% + 中位延迟 ≤ 2.5s」",
      "近 30 天公开探活在线率 ≥ 95%，且未触发任何 Tier 3 警示条件",
      "试错门槛友好：支持 0 元免试，或起充门槛 ≤ ¥10（含未设高门槛）；不属于免费非生产体验组",
      "该模型在 default 默认分组可用，非极低价异常（≥ 0.15x 中位价），无 24h 零调用死链",
    ],
    signals: "展示「本模型已实测」「24h活跃」「可免试 / 低起充」「调用名」与协议标签",
    treatment:
      "严格零自营加权（代码禁止读取域名与自营标记）。任何合规第三方站均可通过免费提交限额测试 Key 申请本模型独立实测入池。",
  },
  {
    tier: "Tier 2 · 全市场原始索引池",
    code: "tier2_indexed",
    badgeCls:
      "bg-blue-50 text-blue-700 ring-1 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
    criteria: [
      "公开报价接口可正常读取，未命中黑名单与 Tier 3 高门槛/异常条件",
      "当前模型尚未完成独立实测（仅站级已验或仅爬报价），或近 24h 活跃度未验、或稳定延迟暂未达 Tier 1 硬门槛",
    ],
    signals: "如实标注「仅站级已验·本模型未单测」或「仅爬报价」「24h未验」及具体未入严选池原因",
    treatment:
      "在默认「全部公开报价」与「全市场索引池」中完整展示，完整保留第三方直达、10 秒配置与实测沙盒入口，绝不隐藏。",
  },
  {
    tier: "Tier 3 · 高门槛与需核实区",
    code: "tier3_caution",
    badgeCls:
      "bg-amber-50 text-amber-800 ring-1 ring-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
    criteria: [
      "命中以下任一项即归入：报价处于极低价高风险带（< 0.15x 中位价或按次 < ¥0.05）",
      "该模型不在 default 默认分组（defaultGroupAvailable = false，需手动建组/切换分组）",
      "公开起充门槛 ≥ ¥50（高额资金锁死试错风险）",
      "近 24 小时监测零调用（idle_24h）冷门或空置线路",
    ],
    signals: "醒目标注「非默认组」「改名/前缀」「¥50起充·无免试」「24h零调用」与「极低风险」",
    treatment:
      "保留在「全部公开报价」与「高门槛/需核实」标签下透明可查，绝不暗箱删除，帮助开发者避开幽灵模型、隐藏改名与盲充踩坑。",
  },
];

const EVIDENCE_GRADE_CONSTITUTION: Array<{
  grade: "L-A" | "L-B" | "L-C" | "L-D";
  name: string;
  badgeCls: string;
  dotCls: string;
  priceFormat: string;
  criteria: string;
  guarantee: string;
}> = [
  {
    grade: "L-A",
    name: "实测铁证",
    badgeCls:
      "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800",
    dotCls: "bg-emerald-500",
    priceFormat: "绿色 ¥X.XX/月（已核实实付）",
    criteria:
      "使用真实 API Key 完成端到端模型路由拨测、同前缀双轮真缓存命中验证，并通过 /api/user/self 扣费前后差分反算核实真实人民币汇率。",
    guarantee: "可进入 Tier 1 严选池与「7 关严验」，超过保鲜期 TTL 后自动降级，绝不永久沿用过期实测。",
  },
  {
    grade: "L-B",
    name: "多源交叉印证",
    badgeCls:
      "bg-blue-50 text-blue-700 ring-1 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800",
    dotCls: "bg-blue-500",
    priceFormat: "蓝色 ≈¥X.XX/月（交叉确认）",
    criteria:
      "综合官方公告、充值页原文、公开状态页、真实 HTTP 响应头（X-Frame-Options / CSP / SameSite）及多方探针交叉确认。",
    guarantee: "汇率与售后等维度达到 L-B 即视作可靠基线，支持一票否决筛选「汇率已核实 (L-A/B)」。",
  },
  {
    grade: "L-C",
    name: "接口自报未核实",
    badgeCls:
      "bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800",
    dotCls: "border-2 border-amber-400 bg-amber-50 dark:bg-amber-950/60",
    priceFormat: "灰色 ~¥X.XX/月（未实扣）",
    criteria:
      "仅来自站点 /api/pricing 或 /api/status 等公开接口自报字段，尚未完成真 Key 实调、真缓存或扣费差分核验。",
    guarantee: "保留全市场透明收录，但明确标注波浪号 ~ 与「站点自报汇率，未实扣核实」，提醒先小额试跑。",
  },
  {
    grade: "L-D",
    name: "未知或过期降级",
    badgeCls:
      "bg-slate-100 text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
    dotCls: "bg-slate-300 dark:bg-slate-600",
    priceFormat: "灰色 — + 汇率未核实",
    criteria:
      "缺乏有效核验证据、命中「疑似出厂默认 7.3（1:1 站忘改）」或「系数未知」风控，或原有证据超出保鲜期 TTL 自动过期。",
    guarantee: "强制降级显示灰色 —（拒绝误导折算人民币），不得进入 Tier 1 严选池，且在最便宜排序中后置。",
  },
];

const TTL_EXPIRATION_ROWS: Array<{
  gate: string;
  dimension: string;
  ttl: string;
  onExpire: string;
  displayRule: string;
}> = [
  {
    gate: "① 开窗",
    dimension: "嵌框 / SameSite / CF 防护预探",
    ttl: "7 天 (168h)",
    onExpire: "降级为 L-D · UNKNOWN，标记「已过保鲜期·待复验」",
    displayRule: "Gate 1 铁律：仅 OPEN 展示「站内预览」；过期或非 OPEN 严禁渲染误导性开窗按钮",
  },
  {
    gate: "② 模型",
    dimension: "公开价目表与单模型路由实测",
    ttl: "价目表 24h / 实测 48h",
    onExpire: "撤销 L-A 单模型实测通过态，提示价目表或实测待复验",
    displayRule: "非 default 默认组标红预警；改名/加前缀显式暴露原站精确调用名",
  },
  {
    gate: "③ 汇率",
    dimension: "充值折算系数与扣费差分核验",
    ttl: "实测 72h / 交叉 48h",
    onExpire: "自动降级为 L-D（汇率未核实）",
    displayRule: "L-D 在比价表强制显示灰色 — 并附「汇率未核实」徽章，绝不拿疑似 7.3 误导折算",
  },
  {
    gate: "④ 活跃",
    dimension: "24h 调用活跃度与公开状态页",
    ttl: "48h",
    onExpire: "降级为 L-D（未知），绝不伪造 24h 活跃",
    displayRule: "第三方 401 隔离站诚实标注无公开调用量；确认 24h 零调用标红预警",
  },
  {
    gate: "⑤ 性能/缓存",
    dimension: "单模型 TTFT、TPS 与双轮真缓存命中",
    ttl: "48h",
    onExpire: "撤回 L-A 实测速度/真缓存通过态，等待下一轮双轮探针复测",
    displayRule: "声称支持缓存但双轮同前缀命中为 0 时识别假缓存并预警",
  },
  {
    gate: "⑥ 注册/起充",
    dimension: "注册开关、邮箱/人机摩擦、起充门槛与支付方式",
    ttl: "7 天 (168h)",
    onExpire: "降级为 L-D（起充与注册状态待复验）",
    displayRule: "暂停注册站点标红落入 Tier 3；支持「可免试/低起充 ≤¥10」一票否决筛选",
  },
  {
    gate: "⑦ 售后",
    dimension: "客服群、工单系统、文档与公开状态页",
    ttl: "14 天 (336h)",
    onExpire: "降级为 L-D（售后渠道待复验）",
    displayRule: "三无风险站（NONE）强制展示红色预警条并自动落入 Tier 3 需核实区",
  },
];

const SITE_TIERS: Array<{
  name: string;
  badge: string;
  badgeCls: string;
  criteria: string;
  treatment: string;
}> = [
  {
    name: "头部第三方",
    badge: "高质量自然站",
    badgeCls:
      "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
    criteria: "近 30 天在线率高、首字延迟健康、通过 L2+/L4+ 实测或历史稳定，价格处于主流稳健/低价观察带。",
    treatment: "在个人性价比与生产主力场景中凭借真实指标自然排在前列；支持申请商务认证核验开票与合同资质。",
  },
  {
    name: "普通第三方",
    badge: "常规公开站",
    badgeCls:
      "bg-slate-100 text-slate-700 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
    criteria: "公开价格接口可读取、无跑路/造假/降智黑名单记录的常规 API 中转服务。",
    treatment: "按统一综合性价比公式客观计算排序分，完整参与全站公开比价与对比，不因商业关系歧视。",
  },
  {
    name: "极低价高风险",
    badge: "透明提示 · 不暗中屏蔽",
    badgeCls:
      "bg-rose-50 text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900",
    criteria: "月估算价低于同模型市场中位价 15%（< 0.15x）或按次价格低于 ¥0.05/次。",
    treatment: "保留公开收录与全量榜可见性，标注「极低价·需核实」警示，价格分封顶（0.50）并施加 ×0.90 风险乘数，外跳前弹出风险确认页。",
  },
  {
    name: "官方试运行（自营）",
    badge: "强制披露 · 零算法加权",
    badgeCls:
      "bg-blue-50 text-blue-700 ring-1 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
    criteria: "RelayPrice 团队维护的官方试运行通道（当前仅保留已实际跑通的 agentied.top）。",
    treatment: "全站强制显示「官方试运行」徽章与淡蓝行底标识，与第三方共享同一套探活脚本与超时阈值；自然排序算法零加权（0% 身份加分）。",
  },
  {
    name: "免费体验",
    badge: "PoC / 0 元试水",
    badgeCls:
      "bg-teal-50 text-teal-700 ring-1 ring-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-900",
    criteria: "明确标价为 ¥0 的公益、福利或限额体验分组。",
    treatment: "标注「免费体验通道」，默认与生产主力场景隔离，在「极客测试」与「全量原始榜」中完整展示，避免误导生产采购。",
  },
];

const ORDERED_PRICE_ZONES: Array<{ zone: PriceZone; band: string; policy: string }> = [
  {
    zone: "extreme-low-risk",
    band: "< 0.15x 市场中位价（或按次 < ¥0.05）",
    policy: "价格分封顶 0.50 不再因更低价加分；叠加 ×0.90 风险乘数；保留公开收录但默认在「个人性价比 / 生产主力」过滤，外跳前弹出风险确认。",
  },
  {
    zone: "low-watch",
    band: "0.15x – 0.60x 市场中位价",
    policy: "正常参与性价比加分（区间线性提升至 1.00），附带「低价·关注稳定性」提示，引导开发者同步核查 30 天在线率与延迟。",
  },
  {
    zone: "mainstream",
    band: "0.60x – 1.80x 市场中位价",
    policy: "主流合理价格区间；0.60x–1.00x 保持平滑价格分，1.00x–1.80x 随溢价线性收敛，由稳定性与延迟主导排序。",
  },
  {
    zone: "premium",
    band: "> 1.80x 市场中位价",
    policy: "标注「溢价服务带」，价格分随相对中位价继续下降至 0；提醒核对是否包含企业合规开票、专属线路或书面 SLA。",
  },
  {
    zone: "free",
    band: "¥0 免费体验",
    policy: "价格分固定 0.50（不因免费挤占生产付费榜首），归入免费体验通道，供 PoC 与低风险试水。",
  },
];

const GOVERNANCE_REDLINES = [
  {
    id: "红线 1",
    title: "自然排序算法零自营加权（0% 身份加分）",
    detail: "综合性价比与榜单排序函数严格禁止读取域名或自营身份字段；相同指标下，自营站与任何第三方站得分完全一致。",
  },
  {
    id: "红线 2",
    title: "竞争性低价本身不构成屏蔽理由",
    detail: "默认关闭基于自营基准价与市场中位价地板的自动屏蔽；低价风险通过四档价格带、场景筛选与外跳确认页透明处理。",
  },
  {
    id: "红线 3",
    title: "同源公开探活与统一超时口径",
    detail: "自营服务与所有第三方站点使用同一套探活脚本、采样频率与超时判定，绝不为自营站开设独立豁免接口。",
  },
  {
    id: "红线 4",
    title: "广告位与返佣合作物理隔离且强制标注",
    detail: "付费推广位永久标注「推广」并置于自然榜单之外；返佣合作站透明标注「合作」，严禁以商业合作换取自然排名或删差评。",
  },
  {
    id: "红线 5",
    title: "黑名单治理留痕与 5 工作日公开申诉",
    detail: "任何标黑、下架、政策调整与认证操作均写入治理审计日志并公开摘要，被处理站点享有明确的书面申诉与复核通道。",
  },
];

const ACTION_META: Record<GovernanceLogAction, { label: string; cls: string }> = {
  flag: {
    label: "风险预警",
    cls: "bg-rose-50 text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900",
  },
  unflag: {
    label: "解除预警",
    cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
  },
  blacklist: {
    label: "加入黑名单",
    cls: "bg-rose-100 text-rose-800 ring-1 ring-rose-300 dark:bg-rose-950 dark:text-rose-200 dark:ring-rose-800",
  },
  unblacklist: {
    label: "移出黑名单",
    cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
  },
  policy_change: {
    label: "策略变更",
    cls: "bg-blue-50 text-blue-700 ring-1 ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900",
  },
  partner_certified: {
    label: "商务认证",
    cls: "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-900",
  },
  affiliate_updated: {
    label: "返佣合作更新",
    cls: "bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
  },
  appeal_resolved: {
    label: "申诉处理完毕",
    cls: "bg-teal-50 text-teal-700 ring-1 ring-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-900",
  },
};

function zoneBadgeClass(tone: "rose" | "amber" | "slate" | "indigo" | "emerald"): string {
  switch (tone) {
    case "rose":
      return "bg-rose-50 text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900";
    case "amber":
      return "bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900";
    case "indigo":
      return "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-900";
    case "emerald":
      return "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900";
    default:
      return "bg-slate-100 text-slate-700 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700";
  }
}

export function GovernancePage() {
  const [copiedEmail, setCopiedEmail] = useState(false);

  const govQ = useQuery({
    queryKey: ["public-governance"],
    queryFn: fetchPublicGovernance,
    staleTime: 60_000,
    retry: 1,
  });

  const gov = govQ.data;

  const auditQ = useQuery({
    queryKey: ["rate-audit-log"],
    queryFn: () => fetchRateAuditLog(),
    staleTime: 60_000,
    retry: 1,
  });
  const auditItems = auditQ.data?.records ?? [];
  const weights = gov?.algorithm.weights ?? {
    stability: 0.35,
    latency: 0.2,
    price: 0.2,
    trust: 0.15,
    feature: 0.1,
  };
  const selfBoost = gov?.algorithm.selfOperatedBoost ?? 0;
  const extremeLowCap = gov?.algorithm.extremeLowCapRatio ?? 0.15;
  const extremeLowMult = gov?.algorithm.extremeLowRiskMultiplier ?? 0.9;
  const policy = gov?.policySummary;
  const partnerStats = gov?.partnerStats;
  const logs = gov?.logs ?? [];

  const copyAppealEmail = async () => {
    try {
      await navigator.clipboard.writeText(APPEAL_EMAIL);
      setCopiedEmail(true);
      setTimeout(() => setCopiedEmail(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-12">
      {/* Hero Charter Header */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs sm:p-7 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-[12px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              RelayPrice 平台治理与透明度宪章
            </div>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px] dark:text-white">
              平台 + 自营公开披露、反「唯低价论」排序与治理审计
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              RelayPrice（<code className="font-mono text-[13px]">agentied.work</code>）公开披露商业身份、排序公式、价格风险分区与治理记录。我们坚持：
              <strong className="font-semibold text-slate-900 dark:text-white">
                竞争性低价本身不构成屏蔽理由，自然排序算法对平台自营零加权（{Math.round(selfBoost * 100)}% 身份加分）
              </strong>
              。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/business"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Building2 className="h-3.5 w-3.5" /> 企业采购与开票说明
            </Link>
            <Link
              href="/about"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Scale className="h-3.5 w-3.5" /> 完整评分方法
            </Link>
          </div>
        </div>

        {/* Live Governance Status Strip */}
        <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-100 pt-5 sm:grid-cols-4 dark:border-slate-800 tnum">
          <div className="rounded-xl bg-slate-50/85 px-3.5 py-2.5 dark:bg-slate-950/60">
            <div className="text-[11.5px] text-slate-500">自营自然排序加权</div>
            <div className="mt-0.5 text-[18px] font-bold text-emerald-600 dark:text-emerald-400">
              {Math.round(selfBoost * 100)}%（严格零加权）
            </div>
          </div>
          <div className="rounded-xl bg-slate-50/85 px-3.5 py-2.5 dark:bg-slate-950/60">
            <div className="text-[11.5px] text-slate-500">价格地板硬屏蔽</div>
            <div className="mt-0.5 text-[15px] font-bold text-slate-900 dark:text-white">
              {policy
                ? !policy.marketFloorEnabled
                  ? "默认关闭（透明分区）"
                  : "已开启 · 市场地板（低价风险观察区可展开）"
                : "默认关闭（透明分区）"}
            </div>
          </div>
          <div className="rounded-xl bg-slate-50/85 px-3.5 py-2.5 dark:bg-slate-950/60">
            <div className="text-[11.5px] text-slate-500">手工黑名单域名</div>
            <div className="mt-0.5 text-[18px] font-bold text-slate-900 dark:text-white">
              {policy ? `${policy.blacklistCount} 家` : "—"}
            </div>
          </div>
          <div className="rounded-xl bg-slate-50/85 px-3.5 py-2.5 dark:bg-slate-950/60">
            <div className="text-[11.5px] text-slate-500">已登记认证 / 返佣合作</div>
            <div className="mt-0.5 text-[15px] font-bold text-blue-600 dark:text-blue-400">
              {partnerStats
                ? `认证 ${partnerStats.certifiedCount} · 返佣 ${partnerStats.affiliateCount}`
                : "公开可查"}
            </div>
          </div>
        </div>
      </section>

      {/* Public rate-audit transparency log */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Scale className="h-4.5 w-4.5 text-violet-600 dark:text-violet-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">汇率审计公开记录（只追加、不改写）</h2>
          </div>
          <Link href="/community" className="text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400">
            在实测广场查看证据流 →
          </Link>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
          管理员评级、群体共识升级与删除操作都会写入独立记录。管理员身份已脱敏，不展示截图与未审核文本。
        </p>
        {auditQ.isLoading ? (
          <p className="mt-3 text-xs text-slate-400">审计记录加载中…</p>
        ) : auditQ.isError ? (
          <p className="mt-3 text-xs text-rose-600">审计记录暂时无法读取，请稍后重试。</p>
        ) : auditItems.length === 0 ? (
          <p className="mt-3 text-xs text-slate-400">暂无审计记录。</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-xs tnum">
              <thead className="text-slate-500">
                <tr className="border-b border-slate-200 dark:border-slate-800">
                  <th className="py-2 pr-3 font-semibold">时间</th>
                  <th className="py-2 pr-3 font-semibold">站点</th>
                  <th className="py-2 pr-3 font-semibold">操作</th>
                  <th className="py-2 pr-3 font-semibold">执行方</th>
                  <th className="py-2 pr-3 font-semibold">等级变化</th>
                  <th className="py-2 pr-3 font-semibold">实充汇率</th>
                  <th className="py-2 font-semibold">证据 / 备注</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {auditItems.slice(0, 30).map((it) => (
                  <tr key={it.id}>
                    <td className="py-2 pr-3 text-slate-500">{formatRelativeTime(it.ts)}</td>
                    <td className="py-2 pr-3 font-mono">{it.domain}</td>
                    <td className="py-2 pr-3">
                      {it.action === "admin_override"
                        ? "管理员覆写"
                        : it.action === "admin_delete"
                          ? "管理员删除覆写"
                          : "群体共识升级"}
                    </td>
                    <td className="py-2 pr-3">{it.actor}</td>
                    <td className="py-2 pr-3 font-bold">
                      {it.prevGrade ?? "—"} → {it.grade ?? "—"}
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {it.prevRate != null ? `${it.prevRate} → ` : ""}
                      {it.rate ?? "—"}
                    </td>
                    <td className="py-2 text-slate-600 dark:text-slate-300">
                      {it.evidenceRef && <span className="mr-1.5 font-mono text-[11px]">{it.evidenceRef}</span>}
                      {it.note}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Constitutional Charter: All-Free Big-Trust 4 Permanent Iron Laws */}
      <section className="rounded-2xl border-2 border-emerald-200/90 bg-gradient-to-br from-emerald-50/55 via-white to-blue-50/40 p-6 shadow-xs dark:border-emerald-900/60 dark:from-emerald-950/25 dark:via-slate-900 dark:to-blue-950/20">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Lock className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              全免费大信任 · 四条永久铁律（宪法级承诺）
            </h2>
          </div>
          <span className="rounded-full bg-emerald-100/90 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">
            永久公开 · 接受全网开发者监督
          </span>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          RelayPrice 坚信「信任是最硬的护城河」。以下四条铁律高于任何短期商业转化指标，写死在产品结构与开源可读规则之中：
        </p>

        <div className="mt-4 grid grid-cols-1 gap-3.5 md:grid-cols-2">
          {FOUR_IRON_LAWS.map((law) => (
            <div
              key={law.num}
              className="flex flex-col justify-between rounded-xl border border-emerald-200/75 bg-white/95 p-4 shadow-2xs dark:border-emerald-900/50 dark:bg-slate-950/65"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center rounded-md bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white">
                    {law.num}
                  </span>
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {law.benchmark}
                  </span>
                </div>
                <h3 className="mt-2.5 text-[14px] font-bold leading-snug text-slate-900 dark:text-white">
                  {law.title}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  {law.detail}
                </p>
              </div>
              {law.proofLink && (
                <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/80">
                  {law.proofLink.href.startsWith("#") ? (
                    <a
                      href={law.proofLink.href}
                      className="text-[11.5px] font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
                    >
                      {law.proofLink.label}
                    </a>
                  ) : (
                    <Link
                      href={law.proofLink.href}
                      className="text-[11.5px] font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
                    >
                      {law.proofLink.label}
                    </Link>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* 3-Tier Curation Pool Objective Admission Criteria + Non-Negotiable Fund Custody Redline */}
      <section
        id="curation-tiers"
        className="rounded-2xl border border-slate-200/85 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              三层严选池准入硬标准（100% 客观规则 · 零身份偏袒）
            </h2>
          </div>
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            解决幽灵模型 / 改名 / 24h零调用 / 高起充四大痛点
          </span>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          针对开发者在低价榜踩坑最多的「点进去找不到模型或改名加前缀」「近 24h 零调用」「默认分组不可用」「¥10+ 高起充且无免试」问题，行情榜通过全公开的三层池自动分层；分层函数严格禁止读取域名、合作关系或自营标记：
        </p>

        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">严选池层级</th>
                <th className="px-3.5 py-2.5 font-semibold">客观准入 / 触发硬标准</th>
                <th className="px-3.5 py-2.5 font-semibold">行内披露信号</th>
                <th className="px-3.5 py-2.5 font-semibold">展示与公平原则</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
              {CURATION_TIER_RULES.map((row) => (
                <tr key={row.code} className="align-top">
                  <td className="px-3.5 py-3 whitespace-nowrap">
                    <span className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-bold ${row.badgeCls}`}>
                      {row.tier}
                    </span>
                    <div className="mt-1 font-mono text-[10.5px] text-slate-400">{row.code}</div>
                  </td>
                  <td className="px-3.5 py-3">
                    <ul className="list-disc space-y-1 pl-4">
                      {row.criteria.map((c) => (
                        <li key={c} className="leading-relaxed">
                          {c}
                        </li>
                      ))}
                    </ul>
                  </td>
                  <td className="px-3.5 py-3 leading-relaxed">{row.signals}</td>
                  <td className="px-3.5 py-3 leading-relaxed">{row.treatment}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Non-Negotiable Redline: Strictly NO Third-Party Top-Up Agency or Escrow Custody */}
        <div className="mt-5 rounded-xl border-2 border-rose-200/90 bg-gradient-to-r from-rose-50/75 via-white to-amber-50/50 p-5 dark:border-rose-900/65 dark:from-rose-950/30 dark:via-slate-950/70 dark:to-amber-950/25">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3 max-w-3xl">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/80 dark:text-rose-300 dark:ring-rose-800">
                <Ban className="h-4.5 w-4.5" />
              </span>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold text-rose-900 dark:text-rose-200">
                    绝不触碰的红线：拒绝陌生第三方代充与资金代管
                  </h3>
                  <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10.5px] font-bold text-rose-700 dark:bg-rose-950 dark:text-rose-300">
                    资金安全铁律
                  </span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                  RelayPrice <strong>永久不提供任何陌生第三方中转站的余额代充、代购、资金池沉淀或“站内托管第三方余额”服务</strong>。陌生第三方站的跑路、风控冻结与上游违约不可控，平台绝不代收用户资金去为不可控主体背书。
                </p>
                <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2 text-[11.5px]">
                  <div className="rounded-lg border border-slate-200/80 bg-white/90 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/70">
                    <div className="font-bold text-slate-900 dark:text-white">选择第三方站：直连官网 · 自主结算</div>
                    <p className="mt-0.5 text-slate-600 dark:text-slate-300">
                      通过本站免费实测数据、沙盒与 10 秒配置中心筛好站后，直接去对方官网自行充值结算，平台零截流、零加价、零资金经手。
                    </p>
                  </div>
                  <div className="rounded-lg border border-blue-200/80 bg-blue-50/40 px-3 py-2 dark:border-blue-900/60 dark:bg-blue-950/25">
                    <div className="font-bold text-slate-900 dark:text-white">官方试运行通道：仅保留已跑通线路</div>
                    <p className="mt-0.5 text-slate-600 dark:text-slate-300">
                      当前仅保留已实际跑通的 agentied.top（DeepSeek 1:1 人民币按量），公开报价档案与扣费配置同源可核对；完整多档位自营体系尚未达到验收标准。
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-rose-200/60 pt-3 dark:border-rose-900/50">
            <Link
              href="/playground"
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-[11.5px] font-semibold text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
            >
              <FlaskConical className="h-3.5 w-3.5" /> L1 免费实测沙盒
            </Link>
            <Link
              href="/setup"
              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-[11.5px] font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300"
            >
              <Wrench className="h-3.5 w-3.5" /> 10 秒配置中心
            </Link>
            <Link
              href="/api"
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-[11.5px] font-semibold text-indigo-700 hover:bg-indigo-50 dark:border-indigo-800 dark:bg-slate-900 dark:text-indigo-300"
            >
              <KeyRound className="h-3.5 w-3.5" /> 查看官方试运行通道说明
            </Link>
          </div>
        </div>
      </section>

      {/* 4-Level Evidence Constitution (L-A/B/C/D) & TTL Auto-Degradation Table */}
      <section
        id="evidence-constitution"
        className="rounded-2xl border border-slate-200/85 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              四级证据宪法（L-A / L-B / L-C / L-D）与保鲜期 TTL 过期降级表
            </h2>
          </div>
          <span className="rounded-full bg-blue-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-blue-700 dark:bg-blue-950/70 dark:text-blue-300">
            开窗 7d · 价目表 24h · 汇率 72h · 性能缓存 48h · 注册起充 7d · 售后 14d
          </span>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          中转站报价、汇率、开窗策略与缓存命中随时可能变化。RelayPrice 用<strong>四级证据等级</strong>严格区分「真 Key 实测」「多源交叉」「接口自报」与「未知/过期」，并为 7 关分别设定硬性<strong>保鲜期 TTL</strong>——到期未复验自动降级，绝不用过期数据或疑似出厂默认 7.3 误导开发者：
        </p>

        {/* 4 Evidence Grades */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {EVIDENCE_GRADE_CONSTITUTION.map((ev) => (
            <div
              key={ev.grade}
              className="flex flex-col justify-between rounded-xl border border-slate-200/85 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/50"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-[11px] font-bold ${ev.badgeCls}`}>
                    <span className={`h-2 w-2 rounded-full ${ev.dotCls}`} aria-hidden="true" />
                    {ev.grade} · {ev.name}
                  </span>
                </div>
                <div className="mt-2 rounded-md bg-white px-2 py-1 font-mono text-[11px] font-semibold text-slate-700 ring-1 ring-slate-200/75 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-800">
                  {ev.priceFormat}
                </div>
                <p className="mt-2 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                  {ev.criteria}
                </p>
              </div>
              <p className="mt-2.5 border-t border-slate-200/70 pt-2 text-[11px] leading-relaxed text-slate-500 dark:border-slate-800 dark:text-slate-400">
                {ev.guarantee}
              </p>
            </div>
          ))}
        </div>

        {/* 7-Gate TTL Auto-Expiration Table */}
        <h3 className="mt-5 text-[13.5px] font-bold text-slate-800 dark:text-slate-100">
          7 关保鲜期 TTL 窗口与自动过期降级规则
        </h3>
        <div className="mt-2.5 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">关卡</th>
                <th className="px-3.5 py-2.5 font-semibold">核验对象</th>
                <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">保鲜期 TTL</th>
                <th className="px-3.5 py-2.5 font-semibold">过期自动降级</th>
                <th className="px-3.5 py-2.5 font-semibold">前端硬性展示约束</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
              {TTL_EXPIRATION_ROWS.map((row) => (
                <tr key={row.gate} className="align-top">
                  <td className="px-3.5 py-2.5 font-bold whitespace-nowrap text-slate-900 dark:text-white">
                    {row.gate}
                  </td>
                  <td className="px-3.5 py-2.5">{row.dimension}</td>
                  <td className="px-3.5 py-2.5 font-mono text-[11.5px] font-semibold whitespace-nowrap text-blue-700 dark:text-blue-300 tnum">
                    {row.ttl}
                  </td>
                  <td className="px-3.5 py-2.5 text-amber-800 dark:text-amber-300">{row.onExpire}</td>
                  <td className="px-3.5 py-2.5">{row.displayRule}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 5 Governance Redlines */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            核心治理五条红线（代码级与制度级约束）
          </h2>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {GOVERNANCE_REDLINES.map((r) => (
            <div
              key={r.id}
              className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-950/50"
            >
              <span className="inline-flex rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-blue-700 dark:bg-blue-950/70 dark:text-blue-300">
                {r.id}
              </span>
              <h3 className="mt-2 text-[13.5px] font-bold text-slate-900 dark:text-white">{r.title}</h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{r.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Section 1: Official Trial Channel Disclosure & Identity Visual Rules */}
      <section className="rounded-2xl border border-blue-200/80 bg-white p-6 dark:border-blue-900/50 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Info className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              一、官方试运行通道公开披露 &amp; 身份视觉标识规则
            </h2>
          </div>
          <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
            强制标注「官方试运行」· 自然排序零加权
          </span>
        </div>

        <p className="mt-2.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          我们主动且永久披露：RelayPrice 运营团队在维护中立比价平台的同时，当前仅保留一条已实际跑通的官方试运行通道{" "}
          <code className="font-mono font-semibold text-slate-800 dark:text-slate-100">agentied.top</code>
          （DeepSeek 1:1 人民币按量；完整的高质量、高性价比、多档位自营体系尚未达到验收标准，未达标线路一律不冒充上架）。该通道与所有第三方站点使用同一套探活脚本、采样频率、超时判定与综合评分代码，不存在任何隐藏加分或监控白名单。
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4">
          {SELF_OPERATED_PROFILES.map((profile) => (
            <div
              key={profile.canonicalDomain}
              className="rounded-xl border border-slate-200/85 border-l-[3px] border-l-blue-500 bg-blue-50/45 p-4 dark:border-slate-800 dark:border-l-blue-500 dark:bg-blue-950/25"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-slate-900 dark:text-white">{profile.brand}</span>
                  <span className="rounded-md bg-blue-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                    官方试运行
                  </span>
                </div>
                <code className="font-mono text-xs text-slate-500 dark:text-slate-400">
                  {profile.canonicalDomain}
                </code>
              </div>
              <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">{profile.tagline}</p>
              <p className="mt-1 text-[11.5px] text-slate-500 dark:text-slate-400">{profile.pricingModelSummary}</p>
              <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
                <Link
                  href={`/site/${encodeURIComponent(profile.canonicalDomain)}`}
                  className="inline-flex items-center gap-1 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                >
                  查看同源实时监控档案 <ArrowRight className="h-3 w-3" />
                </Link>
                <Link
                  href="/api"
                  className="text-slate-600 hover:text-blue-600 hover:underline dark:text-slate-300"
                >
                  查看试运行说明与边界
                </Link>
              </div>
            </div>
          ))}
        </div>

        {/* Identity Visual Highlighting Rules */}
        <div className="mt-5 border-t border-slate-100 pt-5 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[13.5px] font-bold text-slate-900 dark:text-white">
              身份视觉标识规则（排行榜 / 对比表统一适用）
            </h3>
            <span className="text-[11.5px] font-semibold text-emerald-700 dark:text-emerald-400">
              底色仅作身份标识，自然排序零加权（score / valueScore 不读取身份）
            </span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            为了让开发者一眼区分官方试运行、平台资质核验与商业合作关系，同时<strong>不污染自然排名公信力</strong>，排行榜与模型报价表统一采用「行底色 + 左侧 3px 色条 + 身份徽章」做纯视觉呈现；排序函数（<code className="font-mono">score</code> / <code className="font-mono">valueScore</code>）严格不读取身份枚举。
          </p>

          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-200/85 border-l-[3px] border-l-blue-500 bg-blue-50/45 p-3.5 dark:border-slate-800 dark:border-l-blue-500 dark:bg-blue-950/25">
              <div className="flex items-center justify-between gap-2">
                <code className="font-mono text-[11px] font-bold text-blue-800 dark:text-blue-300">self</code>
                <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-800 ring-1 ring-blue-200/80 dark:bg-blue-950 dark:text-blue-200 dark:ring-blue-800">
                  官方试运行
                </span>
              </div>
              <p className="mt-1.5 text-xs text-slate-700 dark:text-slate-300">
                淡蓝底 + 左 3px 蓝条 +「官方试运行」徽章。当前仅 <code className="font-mono">agentied.top</code> 1 家；自然排序零加权。
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/85 border-l-[3px] border-l-emerald-500 bg-emerald-50/45 p-3.5 dark:border-slate-800 dark:border-l-emerald-500 dark:bg-emerald-950/20">
              <div className="flex items-center justify-between gap-2">
                <code className="font-mono text-[11px] font-bold text-emerald-800 dark:text-emerald-300">certified</code>
                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-800 ring-1 ring-emerald-200/80 dark:bg-emerald-950 dark:text-emerald-200 dark:ring-emerald-800">
                  平台认证
                </span>
              </div>
              <p className="mt-1.5 text-xs text-slate-700 dark:text-slate-300">
                淡翡翠绿底 + 左 3px 翡翠条 +「平台认证」徽章。仅授予通过主体资质、开票合同与长期稳定性核验的站点；排序零加权。
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/85 border-l-[3px] border-l-amber-500 bg-amber-50/40 p-3.5 dark:border-slate-800 dark:border-l-amber-500 dark:bg-amber-950/20">
              <div className="flex items-center justify-between gap-2">
                <code className="font-mono text-[11px] font-bold text-amber-800 dark:text-amber-300">affiliate</code>
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-950 dark:text-amber-200 dark:ring-amber-800">
                  合作伙伴
                </span>
              </div>
              <p className="mt-1.5 text-xs text-slate-700 dark:text-slate-300">
                淡琥珀底 + 左 3px 琥珀条 +「合作伙伴」徽章。用于透明标注含推广或返佣合作的第三方站点；排序零加权。
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/85 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-950/45">
              <div className="flex items-center justify-between gap-2">
                <code className="font-mono text-[11px] font-bold text-slate-600 dark:text-slate-300">standard</code>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  常规无底色
                </span>
              </div>
              <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400">
                无底色高亮、无身份徽章。全网普通公开收录站按同一套客观指标参与自然排序。
              </p>
            </div>
          </div>

          <div className="mt-3 rounded-xl border border-slate-200/85 bg-slate-50/80 px-3.5 py-2.5 text-xs leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300 tnum">
            <strong>透明留空说明：</strong>
            {partnerStats && (partnerStats.certifiedCount > 0 || partnerStats.affiliateCount > 0)
              ? `当前已登记平台认证 ${partnerStats.certifiedCount} 家、合作伙伴 ${partnerStats.affiliateCount} 家；未登记类别名单即如实留空。`
              : "当前暂无平台认证 / 合作伙伴站，名单为空即如实留空，绝不为了展示效果凑数挂牌。"}
          </div>
        </div>
      </section>

      {/* Section 2: 5 Site Tiers & 4 Price Zones */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <Layers className="h-4.5 w-4.5 text-indigo-600 dark:text-indigo-400" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            二、五类站点分级与四档价格区间带
          </h2>
        </div>

        <div className="mt-3 rounded-xl border border-emerald-200/80 bg-emerald-50/60 px-4 py-3 text-xs leading-relaxed text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
          <strong>核心声明：「竞争性低价本身不构成屏蔽理由」</strong>。RelayPrice
          仅对存在可核实跑路、模型造假、严重暗扣或安全风险的黑名单站点执行硬屏蔽；正常竞争性低价站点全部公开展示，并通过价格区间带、场景筛选和隐性成本指标帮助开发者自主判断。
        </div>

        {/* 5 Site Tiers Table */}
        <h3 className="mt-5 text-[13.5px] font-bold text-slate-800 dark:text-slate-100">
          2.1 五类站点分级标准
        </h3>
        <div className="mt-2.5 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">站点类别</th>
                <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">页面标识</th>
                <th className="px-3.5 py-2.5 font-semibold">界定依据</th>
                <th className="px-3.5 py-2.5 font-semibold">平台展示与治理方式</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
              {SITE_TIERS.map((tier) => (
                <tr key={tier.name}>
                  <td className="px-3.5 py-2.5 font-semibold whitespace-nowrap text-slate-900 dark:text-white">
                    {tier.name}
                  </td>
                  <td className="px-3.5 py-2.5 whitespace-nowrap">
                    <span className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-semibold ${tier.badgeCls}`}>
                      {tier.badge}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5">{tier.criteria}</td>
                  <td className="px-3.5 py-2.5">{tier.treatment}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* 4 Price Zones + Free */}
        <h3 className="mt-5 text-[13.5px] font-bold text-slate-800 dark:text-slate-100">
          2.2 四档价格区间带（另设 0 元免费体验通道）
        </h3>
        <div className="mt-2.5 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">价格带</th>
                <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">相对市场中位价区间</th>
                <th className="px-3.5 py-2.5 font-semibold">前端提示与算法处理</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
              {ORDERED_PRICE_ZONES.map(({ zone, band, policy: zonePolicy }) => {
                const meta = gov?.priceZones?.[zone] ?? PRICE_ZONE_META[zone];
                return (
                  <tr key={zone}>
                    <td className="px-3.5 py-2.5 whitespace-nowrap">
                      <span
                        className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-semibold ${zoneBadgeClass(meta.tone)}`}
                      >
                        {meta.label}
                      </span>
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-[11.5px] whitespace-nowrap text-slate-800 dark:text-slate-200">
                      {band}
                    </td>
                    <td className="px-3.5 py-2.5">
                      <div>{zonePolicy}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{meta.description}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 3: Anti-Cheapest-Only Value Formula */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <Sliders className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            三、反「唯低价论」新综合性价比公式（完全公开）
          </h2>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          为避免无底线超低价通道刷屏首页、劣币驱逐良币，RelayPrice 的默认「综合性价比」排序将稳定性和延迟设为第一权重，并对低于市场中位价{" "}
          <span className="font-mono font-semibold">{Math.round(extremeLowCap * 100)}%</span> 的极低价报价实施封顶（不再继续加分）与风险折损：
        </p>

        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/80 p-4 font-mono text-xs leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-slate-950/70 dark:text-slate-200">
          <div>
            <strong>ValueScore</strong> = (
            稳定性 × <strong>{Math.round(weights.stability * 100)}%</strong> + 延迟 ×{" "}
            <strong>{Math.round(weights.latency * 100)}%</strong> + 价格 ×{" "}
            <strong>≤ {Math.round(weights.price * 100)}%</strong> + 信任资历 ×{" "}
            <strong>{Math.round(weights.trust * 100)}%</strong> + 功能特性 ×{" "}
            <strong>{Math.round(weights.feature * 100)}%</strong>
            ) × <strong>风险折损乘数</strong>
          </div>
          <div className="mt-1.5 text-[11.5px] text-slate-500 dark:text-slate-400">
            * 身份加分项 = 0（严格禁止引入域名或自营标记）；极低价 &lt; {extremeLowCap.toFixed(2)}x 时价格子分封顶 0.50，ratio &gt; 1.0x 时连续按 max(0, 0.50 × (2 − ratio)) 在 1.0x→2.0x 间从 0.50 降至 0
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 tnum">
          {[
            {
              title: "稳定性",
              pct: `${Math.round(weights.stability * 100)}%`,
              desc: "近 30 天公开探活在线率（0–100% 线性映射）；无监控样本按保守值 0.50 计，防止新站越级压过 99% 老站。",
            },
            {
              title: "首字与响应延迟",
              pct: `${Math.round(weights.latency * 100)}%`,
              desc: "优先取实测 TTFT，否则取接口中位耗时；300ms 内满分 1.00，线性衰减至 3000ms 为 0。",
            },
            {
              title: "价格合理度",
              pct: `≤ ${Math.round(weights.price * 100)}%`,
              desc: "0.15x–1.00x 线性得分 1.00→0.50；< 0.15x 封顶 0.50 不再加分；> 1.00x 按 max(0, 0.50×(2−ratio)) 连续由 0.50 降至 2.0x 时归 0。",
            },
            {
              title: "信任与资历",
              pct: `${Math.round(weights.trust * 100)}%`,
              desc: "60% 实测认证等级（L4+ 1.0 / L2+ 0.85 / L1 0.35 / L0 0.15 / L2! 0）+ 40% 主域名注册时长（3 年满分）。",
            },
            {
              title: "综合功能特性",
              pct: `${Math.round(weights.feature * 100)}%`,
              desc: "由七维站点基础信誉分（价稳、纯净、透明、协议支持与缓存覆盖等）归一化折算。",
            },
          ].map((dim) => (
            <div
              key={dim.title}
              className="rounded-xl border border-slate-200/80 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-950/40"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900 dark:text-white">{dim.title}</span>
                <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[11px] font-bold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                  {dim.pct}
                </span>
              </div>
              <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-400">{dim.desc}</p>
            </div>
          ))}
        </div>

        {/* Risk Multipliers */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-rose-200/80 bg-rose-50/50 p-3.5 dark:border-rose-900/60 dark:bg-rose-950/25">
            <div className="flex items-center justify-between text-xs font-bold text-rose-800 dark:text-rose-200">
              <span>实测或治理预警（isFlagged）</span>
              <span className="font-mono">× 0.50</span>
            </div>
            <p className="mt-1 text-[11.5px] text-rose-700/90 dark:text-rose-300/90">
              存在降智、造假、暗扣或连续故障预警记录的站点直接腰斩排序分。
            </p>
          </div>
          <div className="rounded-xl border border-amber-200/80 bg-amber-50/50 p-3.5 dark:border-amber-900/60 dark:bg-amber-950/25">
            <div className="flex items-center justify-between text-xs font-bold text-amber-900 dark:text-amber-200">
              <span>含陷阱 / 特殊限制分组</span>
              <span className="font-mono">× 0.80</span>
            </div>
            <p className="mt-1 text-[11.5px] text-amber-800/90 dark:text-amber-300/90">
              含逆向、限时、低价引流等特殊限制分组的未预警站点施加 ×0.80 折损。
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-100">
              <span>极低价风险带（&lt; {extremeLowCap.toFixed(2)}x）</span>
              <span className="font-mono">× {extremeLowMult.toFixed(2)}</span>
            </div>
            <p className="mt-1 text-[11.5px] text-slate-600 dark:text-slate-400">
              在价格分封顶 0.50 的基础上，对非预警极低价风险通道再叠乘 ×{extremeLowMult.toFixed(2)}。
            </p>
          </div>
        </div>
      </section>

      {/* Section 4: Commercial Relationship Firewall */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <FileText className="h-4.5 w-4.5 text-amber-600 dark:text-amber-400" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            四、商业关系防火墙
          </h2>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="flex items-center gap-2">
              <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                推广
              </span>
              <h3 className="text-xs font-bold text-slate-900 dark:text-white">商业广告位物理隔离</h3>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              首页顶部精选位、插屏赞助条与滚动高亮位永久标注「推广 / 赞助」角标，全部位于自然榜单排序体系之外；严禁以广告费换取自然排名或评分修改。
            </p>
          </div>
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="flex items-center gap-2">
              <span className="rounded bg-slate-200 px-2 py-0.5 text-[11px] font-bold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                合作
              </span>
              <h3 className="text-xs font-bold text-slate-900 dark:text-white">返佣合作透明标注</h3>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              通过外跳链接产生推介返佣的第三方站点统一透明标注「合作」，返佣参数仅在站内安全白名单域名内拼接，绝不参与排序分计算或影响风险预警。
            </p>
          </div>
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="flex items-center gap-2">
              <span className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                可开票
              </span>
              <h3 className="text-xs font-bold text-slate-900 dark:text-white">商务认证仅核验资质</h3>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              第三方商务认证仅用于核验站点主体稳定性、增值税开票与对公合同能力以进入「企业合规」场景池，不出售自然排名；详见{" "}
              <Link href="/advertise" className="font-semibold text-blue-600 hover:underline dark:text-blue-400">
                商业合作说明 →
              </Link>
              。
            </p>
          </div>
        </div>
      </section>

      {/* Section 5: Live Public Governance Log & 5-Business-Day Appeal */}
      <section
        id="audit-log"
        className="rounded-2xl border border-slate-200/85 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              五、实时公开治理日志 &amp; 站长 5 工作日申诉入口
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              以下治理记录由 <code className="font-mono">/api/v1/governance/public</code> 实时拉取（仅隐藏运营个人邮箱，保留操作类型、目标域名、原因与时间）。
            </p>
          </div>
          {gov?.updatedAt && (
            <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              最近同步：{formatRelativeTime(gov.updatedAt) || gov.updatedAt}
            </span>
          )}
        </div>

        {/* Live Audit Log Table */}
        <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
          {govQ.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              正在加载实时公开治理日志…
            </div>
          ) : govQ.isError ? (
            <div className="flex items-center gap-2 bg-amber-50/70 px-4 py-4 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>暂时无法拉取实时治理日志，请稍后刷新页面重试。</span>
            </div>
          ) : logs.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              当前暂无公开治理变更记录。自新宪章生效后，所有标黑、解除预警、策略修改与合作认证均会自动记录并公示于此。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                  <tr>
                    <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">时间</th>
                    <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">操作类型</th>
                    <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">目标域名</th>
                    <th className="px-3.5 py-2.5 font-semibold">治理原因与依据</th>
                    <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">已通知站方</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
                  {logs.map((entry) => {
                    const meta = ACTION_META[entry.action] ?? {
                      label: entry.action,
                      cls: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
                    };
                    return (
                      <tr key={entry.id}>
                        <td className="px-3.5 py-2.5 font-mono text-[11px] whitespace-nowrap text-slate-500">
                          {entry.createdAt.slice(0, 16).replace("T", " ")}
                        </td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          <span className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-semibold ${meta.cls}`}>
                            {meta.label}
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 font-mono font-semibold whitespace-nowrap text-slate-900 dark:text-white">
                          {entry.targetDomain}
                        </td>
                        <td className="px-3.5 py-2.5">{entry.reason}</td>
                        <td className="px-3.5 py-2.5 whitespace-nowrap">
                          {entry.notifiedTarget ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                              <CheckCircle2 className="h-3.5 w-3.5" /> 是
                            </span>
                          ) : (
                            <span className="text-slate-400">否 / 通用策略</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Station Owner Appeal Process Box */}
        <div className="mt-5 rounded-xl border border-amber-200/85 bg-amber-50/50 p-5 dark:border-amber-900/60 dark:bg-amber-950/25">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-2xl">
              <div className="text-sm font-bold text-slate-900 dark:text-white">
                站长申诉与纠错通道（5 个工作日内书面答复）
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                如果您认为贵站的价格解析、分组识别、风险预警或黑名单处置存在误判，请将<strong>站点域名、受影响模型/分组、复现截图或公开接口证据</strong>发送至公开申诉邮箱。RelayPrice 治理团队承诺在{" "}
                <strong>5 个工作日</strong>内完成核查、给出书面复核结论，并将已确认的修正结果同步公示至上方公开治理日志。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={`mailto:${APPEAL_EMAIL}?subject=${encodeURIComponent("[站长申诉/治理复核] 请填写您的站点域名")}`}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-700"
              >
                <Mail className="h-3.5 w-3.5" />
                发送申诉邮件：{APPEAL_EMAIL}
              </a>
              <button
                type="button"
                onClick={copyAppealEmail}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                {copiedEmail ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedEmail ? "已复制邮箱" : "复制邮箱"}
              </button>
              <Link
                href="/submit"
                className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                在线提交纠错表单 →
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
