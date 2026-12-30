import { useState, type FormEvent } from "react";
import { Link } from "wouter";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Handshake,
  Link2,
  Loader2,
  Send,
  ShieldCheck,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { V3PageHeader, V3WorkspaceFrame } from "../components/V3Primitives";
import { submitBusinessInquiry } from "../lib/api";
import { useAppStore } from "../lib/store";

const PARTNER_STEPS = [
  {
    step: "01",
    icon: Handshake,
    title: "提交渠道审核",
    desc: "免费申请，说明您的内容平台、开源项目、技术社群或企业顾问受众；审核通过后签发专属自营推广标识。",
  },
  {
    step: "02",
    icon: Link2,
    title: "分享专属自营链接",
    desc: "在教程、评测或社群中分享专属自营 API（/api）推荐链接，落地页透明披露推广关系，仅绑定明确确认的新客。",
  },
  {
    step: "03",
    icon: Wallet,
    title: "按净实付消耗结算",
    desc: "仅按归因新客在自营付费 API 的已结算净实付消费计提，排除注册、赠额、免费调用与退款，核对后可转余额或书面结算。",
  },
] as const;

const RED_LINES = [
  {
    title: "公榜分享永久 0 佣金",
    desc: "首页比价、三旗舰横评、站点档案与比价导出永远不绑定推广归因，保证比价网作为第三方裁判的绝对中立。",
  },
  {
    title: "仅限自营付费净实付消费",
    desc: "注册、未消费充值、赠送额度、免费试跑、失败未扣、退款以及第三方中转站外跳均不计入作者佣金。",
  },
  {
    title: "明确披露，拒绝静默劫持",
    desc: "专属自营推广链接首屏明确提示推荐关系，仅在新客同次注册确认时生效，不覆盖已有归属、不溯及老客。",
  },
  {
    title: "审核制分批开放",
    desc: "当前处于首批邀约试运行阶段，不同模型通道按实际毛利空间核定返佣档位，签约前书面确认结算周期与比例。",
  },
] as const;

const PARTNER_FAQS = [
  {
    q: "谁可以申请自营 API 合伙人计划？",
    a: "面向拥有真实开发者受众的技术博主、开源项目作者、AI 编程工具（Claude Code / Cursor / Codex）社群主、独立顾问及企业集成服务商。申请与加入完全免费。",
  },
  {
    q: "佣金按什么口径计算？哪些不计佣？",
    a: "仅按通过您专属自营链接确认注册的新客，在自营 API 产生的已结算付费净消耗计算；按模型通道实际毛利空间分档约定比例。免费额度、赠金、未消耗余额、退款单及第三方比价外跳均不计佣。",
  },
  {
    q: "分享首页比价链接能拿佣金吗？",
    a: "不能。比价网公榜与站点评测严格保持中立，分享公开比价页永远不写入推广归因。如需参与分佣，请使用审核通过后的专属自营 API（/api）推荐链接。",
  },
  {
    q: "审核通过后何时可以查明细与结算？",
    a: "首批合作伙伴采用人工复核 + 定期对账单试运行；自助佣金看板与自动结算流水将在网关逐笔成本账本完全核验后向已签约合伙人开放。",
  },
] as const;

const CHANNEL_TYPES = [
  "X (Twitter) / 独立开发者博主",
  "技术博客 / 公众号 / 知乎 / 掘金",
  "B站 / YouTube / 小红书视频号",
  "开源项目 / GitHub / 插件文档",
  "开发者社群 / 知识星球 / Discord",
  "企业顾问 / 软件集成商",
] as const;

export function PartnerPage() {
  const { authUser } = useAppStore();
  const [contact, setContact] = useState(authUser?.username || "");
  const [channelType, setChannelType] = useState<string>(CHANNEL_TYPES[0]);
  const [channelUrl, setChannelUrl] = useState("");
  const [plan, setPlan] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [doneId, setDoneId] = useState<string | null>(null);
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!contact.trim()) {
      setErr("请填写联系方式（微信 / 邮箱 / QQ / Telegram），方便审核通过后对接。");
      return;
    }
    if (plan.trim().length < 8) {
      setErr("请简单介绍您的受众规模与推广方式（至少 8 个字）。");
      return;
    }
    if (/\b(?:sk|rk|pk|ak)-[A-Za-z0-9._-]{16,}/.test(plan + channelUrl)) {
      setErr("请勿在申请表中填写任何 API 密钥。");
      return;
    }

    setErr(null);
    setBusy(true);
    try {
      const res = await submitBusinessInquiry({
        kind: "business",
        contact: contact.trim(),
        organization: channelType,
        domain: channelUrl.trim() || undefined,
        sourcePage: "/partner",
        message: [
          "[来源: 自营 API 合伙人计划申请]",
          `渠道类型：${channelType}`,
          channelUrl.trim() ? `主页/作品链接：${channelUrl.trim()}` : "",
          `受众与推广计划：${plan.trim()}`,
        ]
          .filter(Boolean)
          .join("\n"),
      });
      setDoneId(res.id);
      setPlan("");
    } catch (e2: unknown) {
      setErr(e2 instanceof Error ? e2.message : "提交失败，请稍后重试或通过页脚联系站长");
    } finally {
      setBusy(false);
    }
  };

  return (
    <V3WorkspaceFrame className="min-w-0 space-y-5">
      <V3PageHeader
        title="自营 API 合伙人计划"
        subtitle="面向创作者、开源作者与社群主的审核制推广计划：与比价公榜严格隔离，仅按自营有效付费消耗结算。"
        actions={
          <>
            <Link
              href="/api"
              className="inline-flex min-h-[34px] items-center gap-1 whitespace-nowrap rounded-full border border-slate-200/90 bg-white px-3 py-1 text-[12px] font-semibold text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              查看自营 API <ArrowRight className="h-3 w-3 text-slate-400" />
            </Link>
            <a
              href="#partner-apply"
              className="inline-flex min-h-[34px] items-center gap-1 whitespace-nowrap rounded-full bg-blue-600 px-3.5 py-1 text-[12px] font-semibold text-white hover:bg-blue-700"
            >
              申请成为合伙人 <ArrowRight className="h-3 w-3" />
            </a>
          </>
        }
      />

      {/* 3-Step Loop */}
      <section className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {PARTNER_STEPS.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.step}
              className="rounded-2xl border border-slate-200/85 bg-white p-4 dark:border-slate-800 dark:bg-slate-900/90"
            >
              <div className="flex items-center justify-between">
                <span className="grid h-8 w-8 place-items-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
                  <Icon className="h-4 w-4" />
                </span>
                <span className="font-mono text-[11px] font-bold text-slate-400">STEP {item.step}</span>
              </div>
              <h2 className="mt-3 text-[14px] font-bold text-slate-900 dark:text-white">{item.title}</h2>
              <p className="mt-1.5 text-[12px] leading-relaxed text-slate-500 dark:text-slate-400">
                {item.desc}
              </p>
            </div>
          );
        })}
      </section>

      {/* Neutrality & Settlement Boundaries */}
      <section className="overflow-hidden rounded-2xl border border-slate-200/85 bg-white dark:border-slate-800 dark:bg-slate-900/90">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-[13px] font-bold text-slate-900 dark:text-white">
              裁判与推广分离：合伙人规则硬边界
            </h2>
          </div>
          <Link
            href="/governance"
            className="text-[11.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            查看平台中立宪章 →
          </Link>
        </div>
        <div className="grid grid-cols-1 divide-y divide-slate-100 sm:grid-cols-2 sm:divide-y-0 dark:divide-slate-800">
          {RED_LINES.map((rule) => (
            <div
              key={rule.title}
              className="border-b border-slate-100 px-4 py-3.5 sm:odd:border-r dark:border-slate-800"
            >
              <div className="text-[12.5px] font-semibold text-slate-900 dark:text-white">{rule.title}</div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                {rule.desc}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Application Form + FAQs */}
      <section id="partner-apply" className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-2xl border border-slate-200/85 bg-white p-5 lg:col-span-7 dark:border-slate-800 dark:bg-slate-900/90">
          <div className="flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h2 className="text-[14px] font-bold text-slate-900 dark:text-white">申请加入首批合伙人</h2>
          </div>
          <p className="mt-1 text-[12px] text-slate-500 dark:text-slate-400">
            免费申请，审核通过后由专人在工作日联系确认适用通道、返佣档位与专属自营推广标识。
          </p>

          {doneId ? (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/80 p-4 text-center dark:border-emerald-800 dark:bg-emerald-950/30">
              <CheckCircle2 className="mx-auto h-7 w-7 text-emerald-600 dark:text-emerald-400" />
              <div className="mt-2 text-[14px] font-bold text-emerald-900 dark:text-emerald-100">
                已收到您的合伙人申请
              </div>
              <p className="mt-1 text-[12px] text-emerald-700 dark:text-emerald-300">
                申请编号：<span className="font-mono font-semibold">{doneId}</span> · 我们将在工作日内完成渠道核验并联系您。
              </p>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="mt-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    联系方式 <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={contact}
                    onChange={(e) => setContact(e.target.value)}
                    placeholder="微信 / 邮箱 / QQ / Telegram"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    主要推广渠道
                  </label>
                  <select
                    value={channelType}
                    onChange={(e) => setChannelType(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  >
                    {CHANNEL_TYPES.map((ct) => (
                      <option key={ct} value={ct}>
                        {ct}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                  主页 / 作品 / 社群链接（选填）
                </label>
                <input
                  type="text"
                  value={channelUrl}
                  onChange={(e) => setChannelUrl(e.target.value)}
                  placeholder="例如 https://github.com/your-repo 或视频/文章主页"
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-[12.5px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                  受众画像与推广计划 <span className="text-rose-500">*</span>
                </label>
                <textarea
                  required
                  rows={3}
                  value={plan}
                  onChange={(e) => setPlan(e.target.value)}
                  placeholder="例如：维护 3,000 人 Claude Code / Cursor 开发者社群，计划在教程文档中推荐稳定的按量自营入口…"
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>

              {err && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
                  {err}
                </div>
              )}

              <div className="flex items-center justify-between gap-3 pt-1">
                <span className="text-[11.5px] text-slate-400">
                  提交信息仅用于合伙人审核与对账对接，严格保密
                </span>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  提交审核申请
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Partner FAQs */}
        <div className="overflow-hidden rounded-2xl border border-slate-200/85 bg-white lg:col-span-5 dark:border-slate-800 dark:bg-slate-900/90">
          <div className="border-b border-slate-100 px-4 py-3 dark:border-slate-800">
            <h2 className="text-[13px] font-bold text-slate-900 dark:text-white">常见问题</h2>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {PARTNER_FAQS.map((item, idx) => {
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
