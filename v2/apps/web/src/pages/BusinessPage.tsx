import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  FileCheck2,
  FileText,
  FlaskConical,
  Info,
  Layers,
  Receipt,
  ShieldCheck,
  Users,
} from "lucide-react";
import {
  classifyTimestampFreshness,
  fmtMoney,
  fmtSecZh,
  SELF_OPERATED_PROFILES,
} from "@relay/shared";
import {
  V3EmptyState,
  V3PageHeader,
  V3WorkspaceFrame,
} from "../components/V3Primitives";
import { SponsoredTestNotice } from "../components/SponsoredTestNotice";
import {
  HeartbeatBarChart,
  LatencyBadge,
  ScoreRingGauge,
  SevenGateBar,
} from "../components/MarketDataVisuals";
import { fetchMarket, fetchSiteDetail, isMaskedDomain } from "../lib/api";
import { copyTextHonestly } from "../lib/gatewayClient";
import { appStore } from "../lib/store";
import { buildSelfOpUrl } from "../lib/utm";

const TRIAL_DOMAIN = "agentied.top";

const PROCUREMENT_MODELS = [
  { slug: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", hint: "高性价比主力推理" },
  { slug: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", hint: "Claude Code / 编程主力" },
  { slug: "gpt-6.2-astra", label: "GPT-6.2 Astra", hint: "Codex / 深度代码推理" },
] as const;

const WORKLOAD_PRESETS = [
  { id: "dev", label: "研发编码", inputM: 50, outputM: 15, cachePct: 60 },
  { id: "agent", label: "高频 Agent", inputM: 200, outputM: 40, cachePct: 80 },
  { id: "chat", label: "通用问答", inputM: 20, outputM: 10, cachePct: 20 },
] as const;

const DELIVERABLES = [
  { num: "01", title: "模型选型与容量建议", desc: "按业务并发与上下文特征匹配主力与备选线路" },
  { num: "02", title: "同负载跨站比价与结算方案", desc: "含输入/输出/缓存分项复算，自营更贵如实列差价" },
  { num: "03", title: "开票主体与月度对账流程", desc: "合同、收款与开票三流一致，附月度明细对账样例" },
  { num: "04", title: "接入上线与自测检查清单", desc: "免充值试跑或小额实测客户端兼容、延迟与防降智" },
] as const;

const TEAM_SCENARIOS = [
  {
    icon: Users,
    title: "研发团队分权用车",
    desc: "主账号统一对公充值，按成员或项目拆分子 Key、模型白名单与额度上限，告别分散贴票报销。",
  },
  {
    icon: Layers,
    title: "同条件复测再放量",
    desc: "支持先在自营免费额度或全网公开站做小额实测，核对首字延迟、缓存命中与账单后再签协议。",
  },
  {
    icon: Receipt,
    title: "对公转账与规范开票",
    desc: "按月导出消耗明细对账，合同主体、收款主体与开票主体三流一致，税点与票种签约前书面确认。",
  },
] as const;

const PURCHASE_TIERS: readonly {
  id: "standard" | "quarter" | "custom";
  range: string;
  name: string;
  summary: string;
}[] = [
  {
    id: "standard",
    range: "¥1k–1w / 月",
    name: "标准对公",
    summary: "统一对公充值、成员/项目子 Key 分权与月度对账单，适用公开按量价或书面核定含税价。",
  },
  {
    id: "quarter",
    range: "¥1w–5w / 月",
    name: "季度协议",
    summary: "季度预付结算，优先保障主力按量通道，部分非底价型号可按书面协议洽谈阶梯方案。",
  },
  {
    id: "custom",
    range: "¥5w+ / 月",
    name: "定制与主备",
    summary: "分组权限、对账周期、异构主备与专属并发配额一对一书面定制，工作日专人跟进。",
  },
];

const PROCUREMENT_STEPS = [
  {
    step: "01",
    title: "免留资跑通比价与自测",
    desc: "先用下方同负载比价单锁定候选，并到自营 API 或实测沙盒验证延迟与客户端兼容。",
  },
  {
    step: "02",
    title: "确认模型清单与开票口径",
    desc: "提交团队主力模型与预期用量，书面确认含税报价表、开票主体、票种及对账周期。",
  },
  {
    step: "03",
    title: "签约对公并分拆子 Key",
    desc: "签订采购协议并对公转账后开通主账号，按成员或项目分配独立限额子 Key。",
  },
  {
    step: "04",
    title: "按月明细对账与复核",
    desc: "月底核对消耗明细单并按约开票；次月续购可结合调价监控核查报价是否变动。",
  },
] as const;

const ENTERPRISE_FAQS = [
  {
    q: "如何对公转账并申请规范开票？",
    a: "支持对公银行转账与书面采购协议，合同主体、收款主体与开票主体保持三流一致。具体票种（普票/专用类目）、税点、开票节点及送达时效，均在签约前以双方书面确认为准，不在页面做脱离实际排班的口头承诺。",
  },
  {
    q: "API 请求数据会用于模型训练吗？（按线路披露隐私口径）",
    a: "本站自营网关侧不将请求正文用于任何模型训练，日志仅用于计费核对与故障诊断。因多上游转发涉及下游处理方协议，我们仅在书面协议明确列明的直连线路范围内提供不训练承诺；对数据隔离有严格要求的团队，可锁定已核白名单线路，严禁切入未核候补线路。",
  },
  {
    q: "能否按业务峰值提升 RPM / TPM 并发限制？",
    a: "可以。提交预期峰值并发、主力模型与上下文长度后，工作日由专人核对上游容量并评估主备线路方案；建议先通过小额压测确认实际吞吐后再正式切量。",
  },
  {
    q: "如何计费？有固定月费或隐形门槛吗？",
    a: "透明按量计费，无固定月费、无强制保底。所有公开单价与同负载估算均列明输入、输出与缓存口径，缺缓存价的候选会直接标注缺项提醒，方便财务与技术独立复算。",
  },
] as const;

interface ProcurementCandidate {
  key: string;
  isSelfOp: boolean;
  name: string;
  domain: string;
  targetHref: string;
  groupName: string;
  inputCny: number | null;
  outputCny: number | null;
  cacheCny: number | null;
  fetchedAt: string | null;
  uptime30d: number | null;
  medianMs: number | null;
  supportsInvoice: boolean;
  supportsContract: boolean;
  liveProbedLabel: string | null;
  marketRow?: Awaited<ReturnType<typeof fetchMarket>>["rows"][number];
}

function calcWorkloadCost(
  cand: Pick<ProcurementCandidate, "inputCny" | "outputCny" | "cacheCny">,
  inputM: number,
  outputM: number,
  cachePct: number,
): { totalCny: number | null; cacheEstimatedWithoutQuote: boolean; missingCorePrice: boolean } {
  if (cand.inputCny == null || cand.outputCny == null) {
    return { totalCny: null, cacheEstimatedWithoutQuote: false, missingCorePrice: true };
  }
  const hitRatio = Math.min(100, Math.max(0, cachePct)) / 100;
  const cachedInM = inputM * hitRatio;
  const freshInM = inputM - cachedInM;
  const cacheEstimatedWithoutQuote = hitRatio > 0 && cand.cacheCny == null;
  const effectiveCachePrice = cand.cacheCny != null ? cand.cacheCny : cand.inputCny;
  const totalCny = freshInM * cand.inputCny + cachedInM * effectiveCachePrice + outputM * cand.outputCny;
  return { totalCny, cacheEstimatedWithoutQuote, missingCorePrice: false };
}

function formatQualificationStatus(supportsInvoice: boolean, supportsContract: boolean): {
  label: string;
  tone: "emerald" | "blue" | "slate";
} {
  if (supportsInvoice && supportsContract) return { label: "已登记票据 + 合同", tone: "emerald" };
  if (supportsInvoice) return { label: "已登记可开票", tone: "emerald" };
  if (supportsContract) return { label: "已登记书面合同", tone: "blue" };
  return { label: "资质待核", tone: "slate" };
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "取价时间待补";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function StationSignals({ row }: { row: Awaited<ReturnType<typeof fetchMarket>>["rows"][number] }) {
  const muted =
    row.siteReachableRecent !== true ||
    row.uptimeSamples === 0 ||
    classifyTimestampFreshness(row.quote.fetchedAt, { staleAfterHours: 12, expiredAfterHours: 48 }).state !== "fresh";
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5">
      {Number.isFinite(row.score) && <ScoreRingGauge score={row.score} />}
      {row.hbStrip && <HeartbeatBarChart hbStrip={row.hbStrip} muted={muted} />}
      <LatencyBadge medianMs={row.medianMs} muted />
      <SevenGateBar passport={row.passport} />
    </div>
  );
}

export function BusinessPage() {
  const [selectedModel, setSelectedModel] = useState<(typeof PROCUREMENT_MODELS)[number]["slug"]>(
    PROCUREMENT_MODELS[0].slug,
  );
  const [inputM, setInputM] = useState<number>(50);
  const [outputM, setOutputM] = useState<number>(15);
  const [cachePct, setCachePct] = useState<number>(60);
  const [onlyRegisteredQual, setOnlyRegisteredQual] = useState<boolean>(false);
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");

  const agentiedQ = useQuery({
    queryKey: ["site-detail", TRIAL_DOMAIN],
    queryFn: () => fetchSiteDetail(TRIAL_DOMAIN),
    staleTime: 120_000,
    retry: 1,
  });

  const marketQ = useQuery({
    queryKey: ["business-enterprise-market", selectedModel, onlyRegisteredQual],
    queryFn: () =>
      fetchMarket({
        model: selectedModel,
        sort: "value",
        ...(onlyRegisteredQual ? { scene: "enterprise" as const } : {}),
        pageSize: 12,
      }),
    staleTime: 120_000,
    retry: 1,
  });

  const trialProfile = SELF_OPERATED_PROFILES[0];
  const trialDirectUrl = trialProfile
    ? buildSelfOpUrl(`https://${trialProfile.canonicalDomain}/`, "sla_selfop", {
        content: trialProfile.canonicalDomain,
      })
    : `https://${TRIAL_DOMAIN}/`;

  const modelMeta =
    PROCUREMENT_MODELS.find((m) => m.slug === selectedModel) ?? PROCUREMENT_MODELS[0];

  const { candidates, selfOpMonthlyCny, snapshotTimeText } = useMemo(() => {
    const selfQuotes = agentiedQ.data?.flagshipQuotes ?? [];
    const selfStation = agentiedQ.data?.station;
    const matchedSelfQuote = selfQuotes.find(
      (q) => q.modelSlug.toLowerCase() === selectedModel.toLowerCase(),
    );

    const rawMarketRows = marketQ.data?.rows ?? [];
    const selfFromMarket = rawMarketRows.find(
      (r) =>
        r.isSelfOperated ||
        r.domain.toLowerCase() === TRIAL_DOMAIN ||
        r.domain.toLowerCase().endsWith(`.${TRIAL_DOMAIN}`),
    );

    const selfCandidate: ProcurementCandidate | null =
      matchedSelfQuote || selfFromMarket
        ? {
            key: `self-${selectedModel}`,
            isSelfOp: true,
            name: selfStation?.name || selfFromMarket?.name || "Agentied API",
            domain: TRIAL_DOMAIN,
            targetHref: `/s/${TRIAL_DOMAIN}`,
            groupName: matchedSelfQuote?.groupName || selfFromMarket?.quote.groupName || "default",
            inputCny: matchedSelfQuote?.inputCny ?? selfFromMarket?.quote.inputCny ?? null,
            outputCny: matchedSelfQuote?.outputCny ?? selfFromMarket?.quote.outputCny ?? null,
            cacheCny: matchedSelfQuote?.cacheCny ?? selfFromMarket?.quote.cacheCny ?? null,
            fetchedAt: selfFromMarket?.quote.fetchedAt ?? null,
            uptime30d: selfStation?.uptime30d ?? selfFromMarket?.uptime30d ?? null,
            medianMs: selfStation?.medianMs ?? selfFromMarket?.medianMs ?? null,
            supportsInvoice: Boolean(selfStation?.supportsInvoice ?? selfFromMarket?.supportsInvoice),
            supportsContract: Boolean(selfStation?.supportsContract ?? selfFromMarket?.supportsContract),
            liveProbedLabel:
              selfFromMarket?.liveBench?.probe && selfFromMarket.liveBench.probe.n7d >= 6
                ? `7日 ${selfFromMarket.liveBench.probe.sr7d.toFixed(0)}% · ${selfFromMarket.liveBench.probe.n7d}次`
                : null,
            marketRow: selfFromMarket,
          }
        : null;

    // Strictly deduplicate self-op from third-party rows and cap external candidates to 6.
    const thirdPartyCandidates: ProcurementCandidate[] = rawMarketRows
      .filter(
        (r) =>
          !r.isSelfOperated &&
          r.domain.toLowerCase() !== TRIAL_DOMAIN &&
          !r.domain.toLowerCase().endsWith(`.${TRIAL_DOMAIN}`),
      )
      .filter((r) => !onlyRegisteredQual || Boolean(r.supportsInvoice || r.supportsContract))
      .slice(0, 6)
      .map((row) => {
        const targetKey = isMaskedDomain(row.domain) ? row.siteToken || row.domain : row.domain;
        const probe = row.liveBench?.probe;
        return {
          key: row.siteToken || row.domain,
          isSelfOp: false,
          name: row.name || row.domain,
          domain: row.domainMasked || row.domain,
          targetHref: `/s/${encodeURIComponent(targetKey)}`,
          groupName: row.quote.groupName,
          inputCny: row.quote.inputCny,
          outputCny: row.quote.outputCny,
          cacheCny: row.quote.cacheCny,
          fetchedAt: row.quote.fetchedAt ?? null,
          uptime30d: row.uptime30d,
          medianMs: row.medianMs,
          supportsInvoice: Boolean(row.supportsInvoice),
          supportsContract: Boolean(row.supportsContract),
          liveProbedLabel:
            probe && probe.n7d >= 6 ? `7日 ${probe.sr7d.toFixed(0)}% · ${probe.n7d}次` : null,
          marketRow: row,
        };
      });

    const combined = [
      ...(selfCandidate ? [selfCandidate] : []),
      ...thirdPartyCandidates,
    ];

    const selfCost = selfCandidate
      ? calcWorkloadCost(selfCandidate, inputM, outputM, cachePct).totalCny
      : null;

    const latestTs =
      combined.map((c) => c.fetchedAt).filter(Boolean).sort().slice(-1)[0] ?? null;

    return {
      candidates: combined,
      selfOpMonthlyCny: selfCost,
      snapshotTimeText: formatShortDate(latestTs),
    };
  }, [agentiedQ.data, marketQ.data, selectedModel, inputM, outputM, cachePct, onlyRegisteredQual]);

  const handleCopyProcurementSheet = async () => {
    const lines = [
      `# AI API 同负载跨站比价采购单（${modelMeta.label}）`,
      `- 生成来源：AI中转站比价（agentied.work/business）`,
      `- 数据快照时间：${snapshotTimeText}`,
      `- 复算负载口径：月输入 ${inputM}M Token（其中缓存命中 ${cachePct}%）+ 月输出 ${outputM}M Token`,
      `- 说明：本单列示本站自营基准及最多 6 条外部候选；第三方更便宜时如实列示差价，缺缓存价或资质待核均已标明。`,
      "",
      "| 站点 / 身份 | 分组 | 输入 ¥/M | 输出 ¥/M | 缓存 ¥/M | 同负载月估 | 较自营差价 | 资质状态 |",
      "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- |",
      ...candidates.map((c) => {
        const calc = calcWorkloadCost(c, inputM, outputM, cachePct);
        const qual = formatQualificationStatus(c.supportsInvoice, c.supportsContract).label;
        const totalStr =
          calc.totalCny == null
            ? "缺关键价"
            : `${fmtMoney(calc.totalCny)}${calc.cacheEstimatedWithoutQuote ? "（缺缓存价按未缓存估）" : ""}`;
        let diffStr = c.isSelfOp ? "自营基准" : "—";
        if (!c.isSelfOp && calc.totalCny != null && selfOpMonthlyCny != null) {
          const diff = calc.totalCny - selfOpMonthlyCny;
          diffStr =
            Math.abs(diff) < 0.01
              ? "与自营持平"
              : diff < 0
                ? `比自营省 ${fmtMoney(Math.abs(diff))}`
                : `比自营贵 ${fmtMoney(diff)}`;
        }
        return `| ${c.name}${c.isSelfOp ? "（本站自营）" : ""} | ${c.groupName} | ${
          c.inputCny != null ? fmtMoney(c.inputCny) : "缺项"
        } | ${c.outputCny != null ? fmtMoney(c.outputCny) : "缺项"} | ${
          c.cacheCny != null ? fmtMoney(c.cacheCny) : "缺缓存价"
        } | ${totalStr} | ${diffStr} | ${qual} |`;
      }),
      "",
      `> 签前复核建议：1) 带自有 Key 到 https://agentied.work/playground 同条件复测；2) 书面确认收款主体、票种税点、报价有效期及直连隐私范围。`,
    ];

    const ok = await copyTextHonestly(lines.join("\n"));
    setCopyStatus(ok ? "copied" : "failed");
    setTimeout(() => setCopyStatus("idle"), 2600);
  };

  return (
    <V3WorkspaceFrame className="min-w-0 tnum space-y-5">
      <V3PageHeader
        title="企业采购与可复算比价单"
        subtitle="同一批月用量同屏算清自营与全网差价，免留资即可导出比价单，先试跑再签对公。"
        actions={
          <>
            <Link
              href="/api"
              className="inline-flex min-h-[34px] items-center gap-1 whitespace-nowrap rounded-full border border-slate-200/90 bg-white px-3 py-1 text-[12px] font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 sm:min-h-0 sm:px-2.5 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              先免费试跑自营 <ArrowRight className="h-3 w-3 text-slate-400" />
            </Link>
            <button
              type="button"
              onClick={handleCopyProcurementSheet}
              className="inline-flex min-h-[34px] items-center gap-1 whitespace-nowrap rounded-full border border-slate-200/90 bg-white px-3 py-1 text-[12px] font-semibold text-slate-700 transition-colors hover:border-emerald-400 hover:text-emerald-700 sm:min-h-0 sm:px-2.5 sm:py-1 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              {copyStatus === "copied" ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  已复制比价单
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-slate-400" />
                  免留资复制比价单
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() =>
                appStore.openInquiryModal(
                  "enterprise",
                  `企业采购方案(${modelMeta.label} · ${inputM}M入/${outputM}M出/${cachePct}%缓)`,
                  null,
                )
              }
              className="inline-flex min-h-[38px] w-full items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-blue-600 px-3.5 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700 sm:min-h-0 sm:w-auto sm:rounded-full sm:px-3 sm:py-1"
            >
              <FileCheck2 className="h-3.5 w-3.5" />
              获取企业采购方案
            </button>
          </>
        }
      />

      {copyStatus === "failed" && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-[12px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          浏览器拦截了剪贴板写入，请检查站点权限后重试，或直接选中下方表格复制。
        </div>
      )}

      {/* Hero Split: Value Props + ModbAPI-inspired 4-Deliverable Summary Sheet */}
      <section className="grid grid-cols-1 gap-4 rounded-2xl border border-slate-200/85 bg-white p-5 lg:grid-cols-12 dark:border-slate-800 dark:bg-slate-900/90">
        <div className="flex flex-col justify-between gap-4 lg:col-span-7">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              中立比价底座 × 规范对公直采
            </div>
            <h2 className="mt-2.5 text-xl font-bold tracking-tight text-slate-900 sm:text-2xl dark:text-white">
              带着真实用量来，拿着可向老板复算的比价采购单走
            </h2>
            <p className="mt-2 text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
              把模型选型、全网差价复算、对公结算、规范开票与技术上线统一到一套透明流程中。即使本次核算第三方更便宜，本单依然如实标出差价并支持免留资导出。
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-3.5 sm:grid-cols-3 dark:border-slate-800">
            {TEAM_SCENARIOS.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-900 dark:text-white">
                    <Icon className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                    {item.title}
                  </div>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                    {item.desc}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: 4-Deliverable Evaluation Sheet */}
        <div className="flex flex-col justify-between rounded-xl border border-slate-200/80 bg-slate-50/75 p-4 lg:col-span-5 dark:border-slate-800 dark:bg-slate-950/60">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                企业采购方案摘要
              </span>
              <FileText className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            </div>
            <div className="mt-1 text-[14px] font-bold text-slate-900 dark:text-white">
              一份财务与技术都能快速评估的 4 件套
            </div>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {DELIVERABLES.map((item) => (
                <div
                  key={item.num}
                  className="rounded-lg border border-slate-200/75 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="font-mono text-[10.5px] font-bold text-blue-600 dark:text-blue-400">
                    {item.num}
                  </div>
                  <div className="mt-0.5 text-[12px] font-semibold text-slate-900 dark:text-white">
                    {item.title}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                    {item.desc}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-200/80 bg-emerald-50/75 px-3 py-2 text-[11.5px] leading-relaxed text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-200">
            <Receipt className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              <strong>付款后按约开票</strong>：合同、收款与开票三流一致，具体票种与税点在签约前书面确认。
            </span>
          </div>
        </div>
      </section>

      {/* Core Moat: Reproducible Same-Workload Procurement Calculator & Comparison */}
      <section className="overflow-hidden rounded-2xl border border-slate-200/85 bg-white dark:border-slate-800 dark:bg-slate-900/90">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          <div>
            <h2 className="text-[14px] font-bold text-slate-900 dark:text-white">
              同负载跨站可复算比价单（自营基准 × 全网候选）
            </h2>
            <p className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
              本页展示所选模型最多 6 条外部候选 + 本站自营基准（去重展示）· 数据快照 {snapshotTimeText}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {PROCUREMENT_MODELS.map((m) => {
              const active = m.slug === selectedModel;
              return (
                <button
                  key={m.slug}
                  type="button"
                  onClick={() => setSelectedModel(m.slug)}
                  className={`rounded-lg px-2.5 py-1 text-[12px] font-semibold transition-colors ${
                    active
                      ? "bg-blue-600 text-white"
                      : "border border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Workload Inputs */}
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-100 bg-slate-50/60 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                月输入量（百万 Token）
              </label>
              <input
                type="number"
                min={1}
                max={100000}
                value={inputM}
                onChange={(e) => setInputM(Math.max(1, Number(e.target.value) || 1))}
                className="mt-1 w-28 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[12.5px] font-semibold text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                月输出量（百万 Token）
              </label>
              <input
                type="number"
                min={0}
                max={100000}
                value={outputM}
                onChange={(e) => setOutputM(Math.max(0, Number(e.target.value) || 0))}
                className="mt-1 w-28 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[12.5px] font-semibold text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                缓存命中率（%）
              </label>
              <input
                type="number"
                min={0}
                max={95}
                value={cachePct}
                onChange={(e) => setCachePct(Math.min(95, Math.max(0, Number(e.target.value) || 0)))}
                className="mt-1 w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[12.5px] font-semibold text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
              {WORKLOAD_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setInputM(p.inputM);
                    setOutputM(p.outputM);
                    setCachePct(p.cachePct);
                  }}
                  className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={onlyRegisteredQual}
                onChange={(e) => setOnlyRegisteredQual(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              仅看已登记票据/合同
            </label>
            <button
              type="button"
              onClick={handleCopyProcurementSheet}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50/80 px-2.5 py-1 text-[11.5px] font-semibold text-emerald-800 hover:bg-emerald-100/80 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
            >
              {copyStatus === "copied" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copyStatus === "copied" ? "已复制 Markdown 比价单" : "复制比价单（免留资）"}
            </button>
          </div>
        </div>

        {/* Unified Comparison Table */}
        <div className="min-w-0">
          {marketQ.isLoading && agentiedQ.isLoading ? (
            <p className="px-4 py-8 text-xs text-slate-400">正在同步 {modelMeta.label} 实时报价…</p>
          ) : marketQ.isError && agentiedQ.isError ? (
            <div className="flex items-center justify-between gap-2 px-4 py-6 text-xs text-amber-700 dark:text-amber-300">
              <span>实时比价数据加载失败，请重试或前往首页选站查看。</span>
              <button
                type="button"
                onClick={() => {
                  void marketQ.refetch();
                  void agentiedQ.refetch();
                }}
                className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                重试
              </button>
            </div>
          ) : candidates.length === 0 ? (
            <V3EmptyState
              title="当前筛选暂无匹配候选"
              action={
                <button
                  type="button"
                  onClick={() => setOnlyRegisteredQual(false)}
                  className="font-semibold text-blue-600 hover:underline"
                >
                  显示全部候选 →
                </button>
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-xs tnum">
                <thead className="border-b border-slate-100 bg-slate-50/70 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">站点 / 分组 / 实测信号</th>
                    <th className="px-3 py-2.5 text-right font-semibold">输入 / 输出 / 缓存 (¥/M)</th>
                    <th className="px-3 py-2.5 text-right font-semibold">同负载月估总价</th>
                    <th className="px-3 py-2.5 text-right font-semibold">较自营差价</th>
                    <th className="px-3 py-2.5 text-right font-semibold">资质核验状态</th>
                    <th className="px-4 py-2.5 text-right font-semibold">复核动作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
                  {candidates.map((cand) => {
                    const calc = calcWorkloadCost(cand, inputM, outputM, cachePct);
                    const qual = formatQualificationStatus(cand.supportsInvoice, cand.supportsContract);
                    const diff =
                      !cand.isSelfOp && calc.totalCny != null && selfOpMonthlyCny != null
                        ? calc.totalCny - selfOpMonthlyCny
                        : null;

                    return (
                      <tr
                        key={cand.key}
                        className={
                          cand.isSelfOp
                            ? "bg-blue-50/35 hover:bg-blue-50/55 dark:bg-blue-950/20 dark:hover:bg-blue-950/30"
                            : "hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                        }
                      >
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={cand.targetHref}
                              className="font-semibold text-slate-900 hover:text-blue-600 hover:underline dark:text-white dark:hover:text-blue-400"
                            >
                              {cand.name}
                            </Link>
                            {cand.isSelfOp && (
                              <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                                本站自营基准
                              </span>
                            )}
                            {cand.liveProbedLabel && (
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                真 Key {cand.liveProbedLabel}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10.5px] text-slate-400">
                            <span>{cand.groupName}</span>
                            {cand.uptime30d != null && <span>30天可达 {cand.uptime30d.toFixed(1)}%</span>}
                            {cand.medianMs != null && <span>抓价 {fmtSecZh(cand.medianMs)}</span>}
                          </div>
                          {cand.marketRow && <StationSignals row={cand.marketRow} />}
                        </td>

                        <td className="px-3 py-2.5 text-right">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {cand.inputCny != null ? fmtMoney(cand.inputCny) : "缺项"} /{" "}
                            {cand.outputCny != null ? fmtMoney(cand.outputCny) : "缺项"}
                          </div>
                          <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                            {cand.cacheCny != null ? (
                              <span>缓 {fmtMoney(cand.cacheCny)}</span>
                            ) : (
                              <span className="text-amber-600 dark:text-amber-400">缺缓存价</span>
                            )}
                          </div>
                        </td>

                        <td className="px-3 py-2.5 text-right">
                          {calc.totalCny != null ? (
                            <>
                              <div className="text-[13px] font-bold text-slate-900 dark:text-white">
                                {fmtMoney(calc.totalCny)}
                              </div>
                              <div className="mt-0.5 text-[10px]">
                                {calc.cacheEstimatedWithoutQuote ? (
                                  <span className="text-amber-600 dark:text-amber-400">
                                    缺缓存价·按未缓存估
                                  </span>
                                ) : (
                                  <span className="text-emerald-600 dark:text-emerald-400">
                                    含缓存同口径可比
                                  </span>
                                )}
                              </div>
                            </>
                          ) : (
                            <span className="text-slate-400">缺关键价·暂不可比</span>
                          )}
                        </td>

                        <td className="px-3 py-2.5 text-right">
                          {cand.isSelfOp ? (
                            <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
                              基准线
                            </span>
                          ) : diff == null ? (
                            <span className="text-slate-400">—</span>
                          ) : Math.abs(diff) < 0.01 ? (
                            <span className="text-slate-500">持平</span>
                          ) : diff < 0 ? (
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                              比自营省 {fmtMoney(Math.abs(diff))}
                            </span>
                          ) : (
                            <span className="text-slate-500 dark:text-slate-400">
                              比自营贵 {fmtMoney(diff)}
                            </span>
                          )}
                        </td>

                        <td className="px-3 py-2.5 text-right">
                          <span
                            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                              qual.tone === "emerald"
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : qual.tone === "blue"
                                  ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                                  : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                            }`}
                          >
                            {qual.label}
                          </span>
                        </td>

                        <td className="px-4 py-2.5 text-right">
                          <div className="inline-flex items-center gap-2">
                            <Link
                              href="/playground"
                              className="inline-flex items-center gap-0.5 font-medium text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
                            >
                              <FlaskConical className="h-3 w-3" />
                              复测
                            </Link>
                            <Link
                              href={cand.targetHref}
                              className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                            >
                              档案 →
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/50 px-4 py-2.5 text-[11.5px] dark:border-slate-800 dark:bg-slate-950/30">
          <div className="flex flex-wrap items-center gap-3">
            <a
              href={trialDirectUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-blue-600 hover:underline dark:text-blue-400"
            >
              访问自营站 {TRIAL_DOMAIN} <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
            <Link
              href={`/?model=${encodeURIComponent(selectedModel)}&scene=enterprise`}
              className="font-medium text-slate-600 hover:text-blue-600 hover:underline dark:text-slate-300"
            >
              去首页查看全部候选 →
            </Link>
            <Link
              href="/changes"
              className="font-medium text-slate-600 hover:text-blue-600 hover:underline dark:text-slate-300"
            >
              续购调价监控 →
            </Link>
          </div>
          <span className="text-slate-400">
            未登记票据仅代表尚未核验，不代表该站不支持开票；第三方需独立核对签约主体
          </span>
        </div>
      </section>

      <SponsoredTestNotice compact />

      {/* 3 Procurement Tiers */}
      <section className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {PURCHASE_TIERS.map((tier) => (
          <button
            key={tier.id}
            type="button"
            onClick={() =>
              appStore.openInquiryModal("enterprise", `档位:${tier.name}(${tier.range})`, tier.id)
            }
            className="flex w-full flex-col justify-between rounded-xl border border-slate-200/85 bg-white p-4 text-left transition-colors hover:border-blue-400 hover:bg-blue-50/25 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-blue-600"
          >
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                  {tier.name}
                </span>
                <span className="font-mono text-[12px] font-semibold text-blue-700 dark:text-blue-300">
                  {tier.range}
                </span>
              </div>
              <p className="mt-1.5 text-[12px] leading-relaxed text-slate-500 dark:text-slate-400">
                {tier.summary}
              </p>
            </div>
            <span className="mt-3 inline-flex items-center gap-1 text-[11.5px] font-semibold text-blue-600 dark:text-blue-400">
              按此档位对接方案 <ArrowRight className="h-3 w-3" />
            </span>
          </button>
        ))}
      </section>

      {/* 4-Step Process + Decision FAQs */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="overflow-hidden rounded-2xl border border-slate-200/85 bg-white lg:col-span-6 dark:border-slate-800 dark:bg-slate-900/90">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
            <h2 className="text-[13px] font-bold text-slate-900 dark:text-white">
              采购与上线流程（从需求到对账）
            </h2>
            <Link
              href="/governance"
              className="text-[11.5px] font-medium text-slate-500 hover:text-blue-600 dark:text-slate-400"
            >
              中立治理宪章 →
            </Link>
          </div>
          <div className="grid grid-cols-1 divide-y divide-slate-100 sm:grid-cols-2 sm:divide-y-0 dark:divide-slate-800">
            {PROCUREMENT_STEPS.map((st) => (
              <div
                key={st.step}
                className="border-b border-slate-100 px-4 py-3.5 sm:odd:border-r dark:border-slate-800"
              >
                <span className="font-mono text-[11px] font-bold text-blue-600 dark:text-blue-400">
                  STEP {st.step}
                </span>
                <div className="mt-0.5 text-[12.5px] font-semibold text-slate-900 dark:text-white">
                  {st.title}
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                  {st.desc}
                </p>
              </div>
            ))}
          </div>
          <div className="flex items-start gap-2 bg-slate-50/70 px-4 py-2.5 text-[11.5px] leading-relaxed text-slate-500 dark:bg-slate-950/40 dark:text-slate-400">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
            <span>
              所有公开按量价、含税报价表、开票类目及工作日响应细则均以双方正式签署的书面合同为准。
            </span>
          </div>
        </div>

        {/* Decision FAQs */}
        <div className="overflow-hidden rounded-2xl border border-slate-200/85 bg-white lg:col-span-6 dark:border-slate-800 dark:bg-slate-900/90">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
            <h2 className="text-[13px] font-bold text-slate-900 dark:text-white">
              采购拍板前常见问答
            </h2>
            <button
              type="button"
              onClick={() => appStore.openInquiryModal("enterprise", "企业采购FAQ咨询", null)}
              className="text-[11.5px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
            >
              联系企业对接 →
            </button>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {ENTERPRISE_FAQS.map((item, idx) => {
              const open = openFaqIdx === idx;
              return (
                <div key={item.q}>
                  <button
                    type="button"
                    onClick={() => setOpenFaqIdx(open ? null : idx)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-[12.5px] font-semibold text-slate-900 hover:bg-slate-50/70 dark:text-white dark:hover:bg-slate-800/40"
                    aria-expanded={open}
                  >
                    <span>{item.q}</span>
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
                        open ? "rotate-180 text-blue-600" : ""
                      }`}
                    />
                  </button>
                  {open && (
                    <div className="px-4 pb-3.5 text-[12px] leading-relaxed text-slate-600 dark:text-slate-300">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </V3WorkspaceFrame>
  );
}
