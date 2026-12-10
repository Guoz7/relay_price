import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  ArrowRight,
  BellRing,
  Building2,
  Camera,
  CheckCircle2,
  Crown,
  Info,
  KeyRound,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { MEMBERSHIP_PLAN } from "@relay/shared";
import { fetchPublicShieldPolicy, redeemProActivationCode } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

type BenefitId = (typeof MEMBERSHIP_PLAN.benefits)[number]["id"];

const BENEFIT_STYLE: Record<
  BenefitId,
  { icon: typeof BellRing; iconBg: string; badge: string }
> = {
  vault_alerts: {
    icon: BellRing,
    iconBg: "bg-indigo-50 text-indigo-600 dark:bg-indigo-950/70 dark:text-indigo-300",
    badge: "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300",
  },
  shot_archive: {
    icon: Camera,
    iconBg: "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/70 dark:text-emerald-300",
    badge: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
  },
  shield_bypass: {
    icon: ShieldCheck,
    iconBg: "bg-amber-50 text-amber-600 dark:bg-amber-950/70 dark:text-amber-300",
    badge: "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  },
};

/** 永久免费清单：与会员权益互不重叠，会员只卖 MEMBERSHIP_PLAN.benefits 的 3 项增量能力。 */
const FREE_FOREVER: ReadonlyArray<{ title: string; desc: string }> = [
  { title: "全站比价与场景筛选", desc: "全部站点、全部模型的价格对比与筛选，不设“看表格门票”。" },
  { title: "90 天公开价格与在线率走势", desc: "站点详情页的历史走势对所有访客公开。" },
  { title: "实测沙盒", desc: "可免注册使用平台每日限额，也可带入自己的 1–3 把 Key 横向对比。" },
  { title: "10 秒客户端配置", desc: "Claude Code / Cursor / Cherry Studio 等客户端配置一键生成。" },
  { title: "Vault 站点仓库", desc: "站点、账号与 Key 保存在本机浏览器；登录后可端到端加密同步到云端，并支持免费导出 JSON 备份与台账 CSV。" },
  { title: "Vault 预警基础预览", desc: "暗涨/掉线预警可免费预览前 3 条；安全预警与合规黑名单永久对所有人开放。" },
];

export function MembershipPage() {
  const qc = useQueryClient();
  const { authUser } = useAppStore();

  const [redeemCode, setRedeemCode] = useState("");
  const [redeemBusy, setRedeemBusy] = useState(false);
  const [redeemErr, setRedeemErr] = useState<string | null>(null);
  const [redeemOk, setRedeemOk] = useState<string | null>(null);

  const policyQ = useQuery({
    queryKey: ["public-shield-policy"],
    queryFn: fetchPublicShieldPolicy,
    staleTime: 60_000,
  });

  const loginHint = `请先登录账号后再兑换 ${MEMBERSHIP_PLAN.name} 激活码`;

  const handleInlineRedeem = async () => {
    if (!authUser) {
      appStore.openAuthGate(loginHint, "login");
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
        `激活成功！已为 ${res.subscription.username} 开通 ${MEMBERSHIP_PLAN.name}（+${res.durationDays} 天，有效期至 ${expDate}）`,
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

  const openInquiry = () =>
    appStore.openInquiryModal("subscription", `${MEMBERSHIP_PLAN.name} ${MEMBERSHIP_PLAN.price}`);

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-12">
      {/* ① Hero */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs sm:p-7 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-[12px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                <Crown className="h-3.5 w-3.5" />
                {MEMBERSHIP_PLAN.billingCycle} · 单档 · 不收“看表格门票”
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
              {MEMBERSHIP_PLAN.name} · {MEMBERSHIP_PLAN.price}
              <span className="ml-2 text-base font-medium text-slate-500 dark:text-slate-400">
                {MEMBERSHIP_PLAN.monthlyEquiv}
              </span>
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              面向多站并用的开发者：{MEMBERSHIP_PLAN.tagline}。比价、走势、实测、配置与 Vault 本地仓库全部永久免费，会员只为下面 3 项增量能力付费。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openInquiry}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
            >
              <Crown className="h-4 w-4" />
              开通 {MEMBERSHIP_PLAN.price} 会员 / 获取激活码
            </button>
            <a
              href="#redeem"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <KeyRound className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              已有激活码 ↓
            </a>
          </div>
        </div>

        <div className="mt-5 flex items-start gap-2 rounded-xl border border-emerald-200/85 bg-emerald-50/65 px-4 py-3 text-xs leading-relaxed text-emerald-950 dark:border-emerald-900/70 dark:bg-emerald-950/35 dark:text-emerald-100">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <p>
            <strong className="font-semibold">先说清楚：</strong>
            只用比价、看走势、测速和生成客户端配置的话，不需要买会员。{MEMBERSHIP_PLAN.summaryLine}
          </p>
        </div>
      </section>

      {/* ② 3 项真实已落地权益 */}
      <section className="space-y-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            会员解锁的 {MEMBERSHIP_PLAN.benefits.length} 项真实能力
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            每一项都已在站内上线，权益以本页为准，不含任何线下承诺或额度返还。
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {MEMBERSHIP_PLAN.benefits.map((b, idx) => {
            const st = BENEFIT_STYLE[b.id];
            const Icon = st.icon;
            return (
              <div
                key={b.id}
                className="flex flex-col rounded-2xl border border-slate-200/85 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="flex items-start justify-between gap-3">
                  <span
                    className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${st.iconBg}`}
                  >
                    <Icon className="h-4.5 w-4.5" />
                  </span>
                  <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${st.badge}`}>
                    {b.badge}
                  </span>
                </div>
                <div className="mt-3 font-mono text-[11px] font-semibold text-slate-400">
                  BENEFIT 0{idx + 1}
                </div>
                <h3 className="mt-0.5 text-[14.5px] font-bold text-slate-900 dark:text-white">{b.title}</h3>
                <p className="mt-1.5 text-xs font-medium leading-relaxed text-slate-700 dark:text-slate-200">
                  {b.shortDesc}
                </p>
                <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{b.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* ③ 免费永久开放 vs 会员解锁 */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">免费永久开放 vs 会员解锁</h2>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
          左边这些不会被收费、不会被收窄；右边是会员唯一出售的内容。
        </p>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-bold text-slate-900 dark:text-white">免费永久开放</div>
              <span className="font-mono text-[11px] font-semibold text-slate-500">¥0</span>
            </div>
            <ul className="mt-3 space-y-2.5">
              {FREE_FOREVER.map((it) => (
                <li key={it.title} className="flex items-start gap-2 text-xs">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
                  <div>
                    <div className="font-semibold text-slate-800 dark:text-slate-100">{it.title}</div>
                    <div className="mt-0.5 leading-relaxed text-slate-600 dark:text-slate-300">{it.desc}</div>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-blue-200/85 bg-blue-50/55 p-4 dark:border-blue-900/60 dark:bg-blue-950/30">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-bold text-blue-950 dark:text-blue-100">会员解锁</div>
              <span className="font-mono text-[11px] font-semibold text-blue-700 dark:text-blue-300">
                {MEMBERSHIP_PLAN.price} · {MEMBERSHIP_PLAN.monthlyEquiv}
              </span>
            </div>
            <ul className="mt-3 space-y-2.5">
              {MEMBERSHIP_PLAN.benefits.map((b) => (
                <li key={b.id} className="flex items-start gap-2 text-xs">
                  <Crown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-white">{b.title}</div>
                    <div className="mt-0.5 leading-relaxed text-slate-600 dark:text-slate-300">{b.shortDesc}</div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* ④ 自助核销 + 诚实分流 */}
      <section
        id="redeem"
        className="rounded-2xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/55 via-white to-blue-50/55 p-6 shadow-xs dark:border-indigo-900/60 dark:from-indigo-950/30 dark:via-slate-900 dark:to-blue-950/25"
      >
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          <div className="lg:col-span-6">
            <div className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
              <Crown className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
              开通会员或直接核销激活码
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              提交联系方式即可获取付款方式与一次性激活码；激活码在右侧自助核销，登录后立即生效。
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={openInquiry}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
              >
                <Crown className="h-4 w-4" />
                开通 {MEMBERSHIP_PLAN.price} 会员
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-indigo-200/80 bg-white/95 p-4 shadow-xs lg:col-span-6 dark:border-indigo-900/60 dark:bg-slate-950/75">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-950 dark:text-indigo-200">
                <KeyRound className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                已有激活码？此处直接核销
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
                  <p className="mt-2 text-[11.5px] font-medium text-rose-600 dark:text-rose-400">{redeemErr}</p>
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
                  登录后可在此输入 <code className="font-mono">RP-PRO-...</code> 激活码直接开通会员。
                </p>
                <button
                  type="button"
                  onClick={() => appStore.openAuthGate(loginHint, "login")}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                >
                  登录并兑换
                </button>
              </div>
            )}
          </div>
        </div>

        {/* 诚实分流 */}
        <div className="mt-6 grid grid-cols-1 gap-3 border-t border-indigo-200/60 pt-5 md:grid-cols-2 dark:border-indigo-900/50">
          <Link
            href="/api"
            className="group flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-blue-300 dark:border-slate-700 dark:bg-slate-900"
          >
            <div>
              <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
                <KeyRound className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                想要一把 Key 跑全模型？
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                会员不含模型调用额度。要一把 Key 跑全模型，请看「自营 API」。
              </p>
            </div>
            <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-blue-600" />
          </Link>
          <Link
            href="/business"
            className="group flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-emerald-300 dark:border-slate-700 dark:bg-slate-900"
          >
            <div>
              <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
                <Building2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                需要对公合同、增值税专票或专属排障？
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                个人会员不含这些服务，请走「企业采购」，按书面采购协议核定。
              </p>
            </div>
            <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-emerald-600" />
          </Link>
        </div>
      </section>
    </div>
  );
}
