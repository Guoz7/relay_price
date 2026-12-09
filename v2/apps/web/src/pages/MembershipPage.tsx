import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  BellRing,
  Building2,
  Calculator,
  CheckCircle2,
  Crown,
  Info,
  KeyRound,
  Loader2,
  ShieldCheck,
  Wrench,
  Zap,
} from "lucide-react";
import { fetchPublicShieldPolicy, redeemProActivationCode } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { buildSelfOpUrl } from "../lib/utm";

const SPEND_PRESETS = [100, 300, 500, 1000, 2000] as const;

const MEMBER_PERKS = [
  {
    icon: Zap,
    tone: "blue",
    badge: "封顶让利 · 绝不亏本跑路",
    title: "高毛利模型封顶批发价",
    desc: "明示平价引流款（如 1:1 人民币 DeepSeek、成本价 Claude）保持透明原价不打折、不搞亏本补贴；仅对高毛利主力模型（GPT 等多模型）提供封顶批发价，年度让利封顶 ¥240，既让重度用户值回年费，又确保通道长期可持续。",
  },
  {
    icon: Activity,
    tone: "emerald",
    badge: "自营主力 · 稳态优先",
    title: "高峰期高稳低延迟专线优先接入",
    desc: "优先接入自营 Odys API / Agentied API 主力高稳通道池，在工作日白天与晚间 Coding Agent 密集并发高峰降低排队与抖动；全部在线率与延迟数据仍由同源探活系统公开可查，不虚构指标。",
  },
  {
    icon: BellRing,
    tone: "indigo",
    badge: "自动盯梢 · 90 天存档",
    title: "自动盯梢防暗涨/掉线 + 90 天历史走势 & 配置导出",
    desc: "Vault 收藏站点出现暗中涨价或掉线波动时自动预警止损；解锁完整 90 天价格与在线率历史走势及登录后快照存档，并支持一键导出 Claude Code / Cursor / Cherry Studio 客户端配置。",
  },
  {
    icon: Wrench,
    tone: "amber",
    badge: "人工响应 · 优先验真",
    title: "优先人工排障与疑似异常模型优先实测验真",
    desc: "遇到接口报错、协议兼容、缓存命中或账单核对问题时享优先人工排查响应；如怀疑全网某站点存在暗中换模、降智或计费漂移，可提交提名优先安排实测验真。",
  },
] as const;

const COMPARISON_ROWS: Array<{
  dim: string;
  free: string;
  member: string;
  studio: string;
}> = [
  {
    dim: "适合人群",
    free: "月耗低于 ¥200 的轻量与尝鲜用户",
    member: "月耗 ¥300+ 重度 Coding Agent / 独立开发者",
    studio: "1–20 人研发团队、外包公司与创业工作室",
  },
  {
    dim: "全站比价与场景筛选",
    free: "全部免费开放（不收“看表格门票”）",
    member: "全部免费开放 + 全量无遮蔽视图",
    studio: "全部免费开放 + 企业合规横向对比导出",
  },
  {
    dim: "历史走势与快照存档",
    free: "未登录 7 天 / 免费登录 30 天走势",
    member: "完整 90 天走势 + 登录后快照存档",
    studio: "90 天走势 + 月度 PDF / Excel 统一对账单",
  },
  {
    dim: "高毛利模型计费策略",
    free: "公开透明按量原价（无年费负担）",
    member: "高毛利主力享封顶批发价（年封顶 ¥240）；平价款不打折",
    studio: "统一对公账户按实际采购方案核定，透明无暗箱倍率",
  },
  {
    dim: "通道稳态与主备保障",
    free: "全网自由比价 + 标准按量直连",
    member: "Odys / Agentied 高峰高稳低延迟专线优先接入",
    studio: "Agentied + Odys 主备双通道不断线（按书面协议核定）",
  },
  {
    dim: "自动盯梢与客户端工具",
    free: "基础收藏、手工测速与公开行情浏览",
    member: "Vault 自动防暗涨/掉线盯梢 + 一键导出 Claude Code / Cursor / Cherry Studio",
    studio: "多程序员统一汇总计费，告别零散个人垫付报销",
  },
  {
    dim: "排障支持与合规开票",
    free: "公开文档与官方交流群互助",
    member: "优先人工排障 + 疑似异常模型优先实测验真",
    studio: "正规合作企业主体对公签约 + 增值税专票 / 普票对接",
  },
];

const PERK_TONE_CLS: Record<string, { iconBg: string; badge: string }> = {
  blue: {
    iconBg: "bg-blue-50 text-blue-600 dark:bg-blue-950/70 dark:text-blue-300",
    badge: "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300",
  },
  emerald: {
    iconBg: "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/70 dark:text-emerald-300",
    badge: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
  },
  indigo: {
    iconBg: "bg-indigo-50 text-indigo-600 dark:bg-indigo-950/70 dark:text-indigo-300",
    badge: "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300",
  },
  amber: {
    iconBg: "bg-amber-50 text-amber-600 dark:bg-amber-950/70 dark:text-amber-300",
    badge: "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  },
};

export function MembershipPage() {
  const qc = useQueryClient();
  const { authUser } = useAppStore();

  const [monthlySpend, setMonthlySpend] = useState<number>(500);
  const [gptShare, setGptShare] = useState<number>(60);
  const [redeemCode, setRedeemCode] = useState("");
  const [redeemBusy, setRedeemBusy] = useState(false);
  const [redeemErr, setRedeemErr] = useState<string | null>(null);
  const [redeemOk, setRedeemOk] = useState<string | null>(null);

  const policyQ = useQuery({
    queryKey: ["public-shield-policy"],
    queryFn: fetchPublicShieldPolicy,
    staleTime: 60_000,
  });

  const isLightUser = monthlySpend < 200;
  const annualSpend = monthlySpend * 12;
  const flatMarginPct = 100 - gptShare;
  const rawWholesaleSaving = Math.round(monthlySpend * (gptShare / 100) * 0.06 * 12);
  const cappedWholesaleSaving = Math.min(240, rawWholesaleSaving);
  const netSaving = cappedWholesaleSaving - 199;
  const capProgressPct = Math.min(100, Math.round((cappedWholesaleSaving / 240) * 100));

  const lightUserAgentiedUrl = buildSelfOpUrl("https://agentied.top/", "membership_calc_light", {
    content: `spend_${monthlySpend}`,
  });
  const bannerAgentiedUrl = buildSelfOpUrl("https://agentied.top/", "membership_banner_light");
  const footerAgentiedUrl = buildSelfOpUrl("https://agentied.top/", "membership_footer_selfop");

  const handleInlineRedeem = async () => {
    if (!authUser) {
      appStore.openAuthGate("请先登录账号后再兑换年度省心会员激活码", "login");
      return;
    }
    const clean = redeemCode.trim().toUpperCase();
    if (!clean) return;
    setRedeemErr(null);
    setRedeemOk(null);
    setRedeemBusy(true);
    try {
      const res = await redeemProActivationCode(clean);
      const expDate = new Date(res.subscription.expiresAt).toLocaleDateString();
      setRedeemOk(
        `激活成功！已为 ${res.subscription.username} 开通年度省心会员（+${res.durationDays} 天，有效期至 ${expDate}）`,
      );
      setRedeemCode("");
      void qc.invalidateQueries({ queryKey: ["public-shield-policy"] });
      void qc.invalidateQueries({ queryKey: ["vault-alerts"] });
      void qc.invalidateQueries({ queryKey: ["market"] });
    } catch (e: unknown) {
      setRedeemErr(e instanceof Error ? e.message : "兑换失败，请检查激活码是否正确或已被使用");
    } finally {
      setRedeemBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-12">
      {/* Hero & Brutal Honesty Positioning */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs sm:p-7 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-[12px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                <Crown className="h-3.5 w-3.5" />
                Costco 式诚实年费 · 不收看表格门票
              </span>
              {policyQ.data?.isSubscriber && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  当前已是有效会员
                  {policyQ.data.subscriptionExpiresAt
                    ? ` · 至 ${new Date(policyQ.data.subscriptionExpiresAt).toLocaleDateString()}`
                    : ""}
                </span>
              )}
            </div>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px] dark:text-white">
              ¥199/年 省心锁客会员（折合 ¥16.6/月）
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              专为月耗 ¥300+ 的重度 Coding Agent / 独立开发者设计：不收“看表格门票”，也不搞亏本全场打折，只卖高毛利模型封顶批发价、高峰稳态专线、自动盯梢防暗涨与优先排障。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => appStore.openInquiryModal("subscription", "年度省心会员 ¥199/年")}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
            >
              <Crown className="h-4 w-4" />
              开通 ¥199/年 会员 / 兑换激活码
            </button>
            <a
              href="#payback-calc"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Calculator className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              3 秒算回本账 ↓
            </a>
          </div>
        </div>

        {/* Explicit Anti-Overselling Banner */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200/85 bg-emerald-50/65 px-4 py-3 text-xs leading-relaxed text-emerald-950 dark:border-emerald-900/70 dark:bg-emerald-950/35 dark:text-emerald-100">
          <div className="flex items-start gap-2 max-w-3xl">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <p>
              <strong className="font-semibold">先劝退、再算账：</strong>
              月消费低于 ¥200 的轻量用户，不建议买年费会员——直接免费用 RelayPrice 比价 + Agentied 透明按量充值更划算！
            </p>
          </div>
          <a
            href={bannerAgentiedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-300/80 bg-white px-2.5 py-1.5 text-[11.5px] font-semibold text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
          >
            轻量按量直连 Agentied <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        </div>
      </section>

      {/* Interactive 「3 秒算一笔回本账」 Calculator */}
      <section
        id="payback-calc"
        className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Calculator className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              3 秒算一笔回本账（按真实封顶口径，不吹牛）
            </h2>
          </div>
          <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
            拖动滑块实时测算 · 低用量直接提示别买
          </span>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Controls */}
          <div className="space-y-5 lg:col-span-5">
            {/* Monthly API Spend */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
              <div className="flex items-baseline justify-between gap-2">
                <label
                  htmlFor="membership-monthly-spend"
                  className="text-xs font-semibold text-slate-700 dark:text-slate-200"
                >
                  每月 API 实际消费金额
                </label>
                <span className="font-mono text-lg font-bold text-blue-600 tnum dark:text-blue-400">
                  ¥{monthlySpend.toLocaleString()}
                  <span className="ml-0.5 text-xs font-medium text-slate-500">/月</span>
                </span>
              </div>
              <input
                id="membership-monthly-spend"
                type="range"
                min={50}
                max={2000}
                step={50}
                value={monthlySpend}
                onChange={(e) => setMonthlySpend(Number(e.target.value))}
                className="mt-3 w-full accent-blue-600 cursor-pointer"
              />
              <div className="mt-1 flex justify-between font-mono text-[11px] text-slate-400 tnum">
                <span>¥50</span>
                <span>¥200 劝退线</span>
                <span>¥1,000</span>
                <span>¥2,000</span>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {SPEND_PRESETS.map((amt) => {
                  const active = monthlySpend === amt;
                  return (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setMonthlySpend(amt)}
                      className={`rounded-lg px-2.5 py-1 font-mono text-[11.5px] font-semibold tnum transition-colors ${
                        active
                          ? "bg-blue-600 text-white shadow-xs"
                          : "border border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                      }`}
                    >
                      ¥{amt.toLocaleString()}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* High-margin model share */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
              <div className="flex items-baseline justify-between gap-2">
                <label
                  htmlFor="membership-gpt-share"
                  className="text-xs font-semibold text-slate-700 dark:text-slate-200"
                >
                  高毛利模型占比（GPT / 多模型）
                </label>
                <span className="font-mono text-base font-bold text-slate-900 tnum dark:text-white">
                  {gptShare}%
                </span>
              </div>
              <input
                id="membership-gpt-share"
                type="range"
                min={20}
                max={80}
                step={5}
                value={gptShare}
                onChange={(e) => setGptShare(Number(e.target.value))}
                className="mt-3 w-full accent-blue-600 cursor-pointer"
              />
              <div className="mt-1 flex justify-between font-mono text-[11px] text-slate-400 tnum">
                <span>20%</span>
                <span>默认 60%</span>
                <span>80%</span>
              </div>
              <p className="mt-2.5 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                其余 <strong className="font-mono text-slate-700 dark:text-slate-200">{flatMarginPct}%</strong>{" "}
                视作平价引流款（如 1:1 DeepSeek / 成本价 Claude），按透明原价计费，不计入折扣让利。
              </p>
            </div>
          </div>

          {/* Result Panel */}
          <div className="lg:col-span-7">
            {isLightUser ? (
              <div className="flex h-full flex-col justify-between rounded-2xl border border-emerald-200/90 bg-emerald-50/55 p-5 dark:border-emerald-900/70 dark:bg-emerald-950/30">
                <div>
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11.5px] font-semibold text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-200">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    诚实建议 · 省下这 ¥199
                  </div>
                  <h3 className="mt-3 text-lg font-bold text-emerald-950 dark:text-emerald-100">
                    你当前用量偏轻，不用花 ¥199 买年费
                  </h3>
                  <p className="mt-2 text-xs leading-relaxed text-emerald-900/90 dark:text-emerald-200/90">
                    按每月消费 <strong className="font-mono tnum">¥{monthlySpend}</strong>（年耗约{" "}
                    <strong className="font-mono tnum">¥{annualSpend.toLocaleString()}</strong>）、高毛利模型占比{" "}
                    <strong className="font-mono tnum">{gptShare}%</strong> 计算，高毛利封顶批发价全年仅能为你省约{" "}
                    <strong className="font-mono tnum">¥{cappedWholesaleSaving}</strong>，明显低于 ¥199 年费。
                  </p>
                  <p className="mt-2 text-xs leading-relaxed text-emerald-900/85 dark:text-emerald-200/85">
                    RelayPrice 的全站比价、5 大场景筛选、搜索与基础历史走势本来就完全免费开放——直接按需充值透明按量通道，比买会员更省钱。
                  </p>
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t border-emerald-200/70 pt-4 dark:border-emerald-900/60">
                  <a
                    href={lightUserAgentiedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700"
                  >
                    免费按量直连 Agentied API →
                  </a>
                  <Link
                    href="/"
                    className="inline-flex items-center gap-1 rounded-xl border border-emerald-300/80 bg-white px-3.5 py-2.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
                  >
                    回首页免费比价
                  </Link>
                </div>
              </div>
            ) : (
              <div className="flex h-full flex-col justify-between rounded-2xl border border-blue-200/85 bg-gradient-to-br from-blue-50/55 via-white to-slate-50/70 p-5 dark:border-blue-900/60 dark:from-blue-950/30 dark:via-slate-900 dark:to-slate-950/60">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-100/90 px-2.5 py-0.5 text-[11.5px] font-semibold text-blue-800 dark:bg-blue-900/60 dark:text-blue-200">
                      <Crown className="h-3.5 w-3.5" />
                      年消费约 ¥{annualSpend.toLocaleString()} · 封顶回本测算
                    </span>
                    <span className="font-mono text-[11.5px] text-slate-500 tnum dark:text-slate-400">
                      年费 ¥199（¥16.6/月）
                    </span>
                  </div>

                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                      <div className="text-[11.5px] text-slate-500 dark:text-slate-400">
                        高毛利模型封顶让利（年上限 ¥240）
                      </div>
                      <div className="mt-1 flex items-baseline gap-1.5">
                        <span className="font-mono text-2xl font-bold text-blue-600 tnum dark:text-blue-400">
                          ¥{cappedWholesaleSaving}
                        </span>
                        <span className="text-xs text-slate-500">/ 年</span>
                        {rawWholesaleSaving > 240 && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            已触达 ¥240 封顶
                          </span>
                        )}
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <div
                          className="h-full rounded-full bg-blue-600 transition-all"
                          style={{ width: `${capProgressPct}%` }}
                        />
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                      <div className="text-[11.5px] text-slate-500 dark:text-slate-400">
                        扣减 ¥199 年费后的净账面结果
                      </div>
                      {netSaving >= 0 ? (
                        <>
                          <div className="mt-1 flex items-baseline gap-1.5">
                            <span className="font-mono text-2xl font-bold text-emerald-600 tnum dark:text-emerald-400">
                              净省 ¥{netSaving}
                            </span>
                            <span className="text-xs text-slate-500">/ 年</span>
                          </div>
                          <p className="mt-1 text-[11px] text-emerald-700 dark:text-emerald-300">
                            单靠封顶让利已覆盖年费，3 项专线与盯梢权益相当于零成本获得
                          </p>
                        </>
                      ) : (
                        <>
                          <div className="mt-1 flex items-baseline gap-1.5">
                            <span className="font-mono text-2xl font-bold text-slate-900 tnum dark:text-white">
                              净支出 ¥{Math.abs(netSaving)}
                            </span>
                            <span className="text-xs text-slate-500">
                              （约 ¥{(Math.abs(netSaving) / 12).toFixed(1)}/月）
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                            相当于每月花 ¥{(Math.abs(netSaving) / 12).toFixed(1)} 买下方 3 项高稳专线与防暗涨盯梢
                          </p>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Honest Cap Annotation */}
                  <p className="mt-3 rounded-xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-[11.5px] leading-relaxed text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                    平价引流款如 1:1 DeepSeek / 成本价 Claude 保持透明原价不打折；仅高毛利主力模型享封顶批发价，年度让利封顶 ¥240，既让你值回年费又确保通道长期可持续不跑路。
                  </p>

                  {/* 3 Zero-Marginal-Cost High-Value Perks */}
                  <div className="mt-3.5 space-y-1.5">
                    <div className="text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                      除了封顶让利，更核心的是这 3 项重度开发刚需：
                    </div>
                    <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
                      <li className="flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        <span>Odys / Agentied 高峰高稳低延迟专线优先接入</span>
                      </li>
                      <li className="flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        <span>Vault 自动盯梢防暗涨 / 掉线 + 90 天历史走势与快照存档</span>
                      </li>
                      <li className="flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        <span>优先人工工单排障 + 疑似异常模型优先实测验真</span>
                      </li>
                    </ul>
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-200/80 pt-4 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() =>
                      appStore.openInquiryModal(
                        "subscription",
                        `年度省心会员 ¥199/年 · 月耗约¥${monthlySpend} · 高毛利占比${gptShare}%`,
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
                  >
                    <Crown className="h-4 w-4" />
                    开通 ¥199/年 会员 / 获取激活码
                  </button>
                  <Link
                    href="/sla"
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-blue-600 dark:text-slate-300"
                  >
                    月耗 ¥1,000+ 需开增值税发票？看团队方案 →
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 4 Clear Member Perks Cards */}
      <section className="space-y-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            一、¥199/年 省心会员的 4 项实在权益
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            没有晦涩的权益术语，也不设“不付费就看不了比价表”的人为门槛，每一条都是月耗 ¥300+ 开发者的日常痛点。
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {MEMBER_PERKS.map((perk, idx) => {
            const Icon = perk.icon;
            const tone = PERK_TONE_CLS[perk.tone] ?? PERK_TONE_CLS.blue!;
            return (
              <div
                key={perk.title}
                className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${tone.iconBg}`}
                    >
                      <Icon className="h-4.5 w-4.5" />
                    </span>
                    <div>
                      <div className="font-mono text-[11px] font-semibold text-slate-400">
                        PERK 0{idx + 1}
                      </div>
                      <h3 className="text-[14.5px] font-bold text-slate-900 dark:text-white">
                        {perk.title}
                      </h3>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${tone.badge}`}
                  >
                    {perk.badge}
                  </span>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  {perk.desc}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* 3-Column Honest Comparison Table */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              二、按真实用量对号入座：免费 vs ¥199/年 会员 vs 小团队开票
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              三档定位边界清清楚楚：轻度用户白嫖比价、重度个人省心省时间、小团队统一账单拿专票。
            </p>
          </div>
          <Link
            href="/sla"
            className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
          >
            去测算 1–20 人团队统一账单 <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800">
                <th className="w-[18%] py-3 pr-3 font-semibold text-slate-500 dark:text-slate-400">
                  对比维度
                </th>
                <th className="w-[26%] rounded-tl-xl bg-slate-50/90 px-3.5 py-3 font-bold text-slate-900 dark:bg-slate-950/60 dark:text-white">
                  <div>免费开放（轻量用户）</div>
                  <div className="mt-0.5 font-mono text-[11px] font-medium text-slate-500">
                    ¥0 · 全站比价直接用
                  </div>
                </th>
                <th className="w-[28%] bg-blue-50/75 px-3.5 py-3 font-bold text-blue-950 dark:bg-blue-950/40 dark:text-blue-100">
                  <div className="flex items-center gap-1.5">
                    <span>¥199/年 省心会员（重度个人）</span>
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] font-semibold text-blue-700 dark:text-blue-300">
                    ¥199/年（折合 ¥16.6/月）
                  </div>
                </th>
                <th className="w-[28%] rounded-tr-xl bg-emerald-50/65 px-3.5 py-3 font-bold text-emerald-950 dark:bg-emerald-950/35 dark:text-emerald-100">
                  <Link href="/sla" className="inline-flex items-center gap-1 hover:underline">
                    <span>小团队统一账单（1–20人工作室）</span>
                    <ArrowRight className="h-3 w-3" />
                  </Link>
                  <div className="mt-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                    按采购方案核定 → /sla
                  </div>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {COMPARISON_ROWS.map((row) => (
                <tr key={row.dim} className="align-top">
                  <td className="py-3 pr-3 font-semibold text-slate-800 dark:text-slate-200">
                    {row.dim}
                  </td>
                  <td className="bg-slate-50/40 px-3.5 py-3 leading-relaxed text-slate-600 dark:bg-slate-950/30 dark:text-slate-300">
                    {row.free}
                  </td>
                  <td className="bg-blue-50/30 px-3.5 py-3 leading-relaxed font-medium text-slate-800 dark:bg-blue-950/20 dark:text-slate-100">
                    {row.member}
                  </td>
                  <td className="bg-emerald-50/25 px-3.5 py-3 leading-relaxed text-slate-700 dark:bg-emerald-950/15 dark:text-slate-200">
                    {row.studio}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Action Strip + Direct Inline Activation Code Redemption */}
      <section className="rounded-2xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/55 via-white to-blue-50/55 p-6 shadow-xs dark:border-indigo-900/60 dark:from-indigo-950/30 dark:via-slate-900 dark:to-blue-950/25">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-center">
          <div className="lg:col-span-6">
            <div className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
              <Crown className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
              算明白账了？开通年度省心会员或直接核销激活码
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              提交联系方式即可获取付款方式与一次性激活码；如果你还在犹豫用量，先用免费比价或透明按量通道试跑一个月再决定也完全没关系。
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => appStore.openInquiryModal("subscription", "年度省心会员 ¥199/年")}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
              >
                <Crown className="h-4 w-4" />
                开通 ¥199/年 会员 / 兑换激活码
              </button>
              <Link
                href="/sla"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Building2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                1–20 人团队统一开票 →
              </Link>
              <a
                href={footerAgentiedUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-blue-600 dark:text-slate-300"
              >
                按量直连 Agentied <ArrowUpRight className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>

          {/* Inline Activation-Code Redeem Shortcut */}
          <div className="rounded-xl border border-indigo-200/80 bg-white/95 p-4 shadow-xs lg:col-span-6 dark:border-indigo-900/60 dark:bg-slate-950/75">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-950 dark:text-indigo-200">
                <KeyRound className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                已有激活码？此处直接核销秒生效
              </span>
              {authUser ? (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  已登录：{authUser.username}
                </span>
              ) : (
                <span className="text-[11px] text-slate-500 dark:text-slate-400">需先登录账号绑定有效期</span>
              )}
            </div>

            {authUser ? (
              <>
                <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={redeemCode}
                    onChange={(e) => setRedeemCode(e.target.value)}
                    placeholder="输入一次性激活码，如 RP-PRO-XXXX-XXXX-XXXX"
                    className="flex-1 rounded-lg border border-indigo-200 bg-white px-3 py-2 font-mono text-xs uppercase text-slate-900 outline-none focus:border-indigo-500 dark:border-indigo-800 dark:bg-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    disabled={redeemBusy || !redeemCode.trim()}
                    onClick={() => void handleInlineRedeem()}
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-indigo-700 disabled:opacity-55"
                  >
                    {redeemBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <KeyRound className="h-3.5 w-3.5" />
                    )}
                    立即兑换
                  </button>
                </div>
                {redeemErr && (
                  <p className="mt-2 text-[11.5px] font-medium text-rose-600 dark:text-rose-400">
                    {redeemErr}
                  </p>
                )}
                {redeemOk && (
                  <p className="mt-2 text-[11.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                    {redeemOk}
                  </p>
                )}
              </>
            ) : (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11.5px] text-slate-600 dark:text-slate-400">
                  登录后可在此输入 <code className="font-mono">RP-PRO-...</code> 激活码直接开通并同步 90 天权益。
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => appStore.openAuthGate("请先登录账号后再兑换年度省心会员激活码", "login")}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    登录并兑换
                  </button>
                  <button
                    type="button"
                    onClick={() => appStore.openInquiryModal("subscription", "年度省心会员激活码兑换")}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 dark:border-indigo-800 dark:bg-slate-900 dark:text-indigo-300"
                  >
                    打开兑换弹窗
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
