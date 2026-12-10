import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Database,
  ExternalLink,
  FileCheck2,
  Layers,
  Loader2,
  Mail,
  Send,
  ShieldCheck,
} from "lucide-react";
import { MEMBERSHIP_PLAN } from "@relay/shared";
import { fetchPublicAds, fetchPublicShieldPolicy, type AdSlotItem } from "../lib/api";
import { appStore } from "../lib/store";
import { buildSelfOpUrl } from "../lib/utm";
import { getAdAccentTheme, normalizeAdHref } from "../components/HomeShowcaseDeck";

const SUBMIT_EMAIL = "submit@agentied.work";
const GITHUB_ISSUES_URL = "https://github.com/Guoz7/relay_price/issues/new";
const QQ_GROUP = "132871458";

const PLACEMENT_SPECS = [
  {
    id: "hero_spotlight",
    name: "首页顶部精选展示位",
    code: "hero_spotlight",
    slots: "至多 2 席",
    badge: "透明标注 · 择优开放",
    accent: "blue",
    desc: "位于首页指挥条下方、主比价表上方，强制标注「自营主力 / 合作推荐」，与下方自然排序列表完全隔离。",
    features: [
      "当前优先用于团队自营透明示范（Agentied / Odys）",
      "仅向近 30 天在线率健康且无风险记录的认证站择优开放排期",
      "支持配置专属优惠码，清晰告知合作身份不误导用户",
    ],
  },
  {
    id: "inline_feed",
    name: "主表原生合作提示条",
    code: "inline_feed",
    slots: "至多 1 席",
    badge: "低打扰横条",
    accent: "amber",
    desc: "穿插在主比价表第 5 名与第 6 名之间，作为独立的合作信息提示条，不占用自然榜单名次。",
    features: [
      "原生横向轻提示，不遮挡真实行情与排序指标",
      "适合合规站点发布透明公开的实测体验活动",
      "强制标注合作标签，出现异常故障可立即下线",
    ],
  },
  {
    id: "marquee_featured",
    name: "顶部滚动精选轮播位",
    code: "marquee_featured",
    slots: "择优轮播",
    badge: "与实时指标联动",
    accent: "emerald",
    desc: "在顶部高稳站点卡片流中展示实时报价、30 天在线率与响应耗时，所有数据均取自平台同源探活。",
    features: [
      "不隐藏真实波动与延迟数据，以客观探活结果为前提",
      "悬停可细看公开报价并跳转站点完整公开档案",
      "严格服从平台治理宪章，绝不豁免风险标注",
    ],
  },
];

const AD_RULES = [
  {
    title: "严守客观独立红线（0% 排名加权）",
    desc: "任何商业展示或返佣合作与自然榜单排序完全物理隔离。付费合作绝不修改综合评分、实测结果或人为拔高自然排名。",
  },
  {
    title: "强制透明标示身份",
    desc: "所有自营与商业合作席位均明确标注「平台自营 / 合作 / 赞助」，让开发者一眼区分客观评测与合作信息。",
  },
  {
    title: "稳定性与验真准入门槛",
    desc: "展示位仅择优接受 30 天在线率健康、无降智/造假/跑路风险记录的正规站点；合作期若监测到异常可随时暂停。",
  },
  {
    title: "克制商业化，公信力优先",
    desc: "平台现阶段优先做好小团队统一开票、个人会员与第三方免费技术认证，不激进兜售早期广告位。",
  },
];

function LiveSponsorPreviewCard({ slot }: { slot: AdSlotItem }) {
  const theme = getAdAccentTheme(slot.accent);
  const { href, external } = normalizeAdHref(slot.targetUrl);
  const safeHref = external
    ? buildSelfOpUrl(href, "advertise_preview", { content: slot.stationDomain ?? undefined })
    : href;
  return (
    <div className="relative flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-200/85 bg-white p-4 pl-5 shadow-xs transition-all hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900">
      <span className={`absolute inset-y-0 left-0 w-1 ${theme.ribbon}`} aria-hidden="true" />
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-[11px] font-semibold ${theme.badge}`}
            >
              {slot.badge}
            </span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              {slot.placement}
            </span>
          </div>
          {slot.stationDomain && (
            <span className="font-mono text-[11.5px] text-slate-400 dark:text-slate-500">
              {slot.stationDomain}
            </span>
          )}
        </div>
        <h3 className="mt-2.5 text-[15px] font-semibold text-slate-900 dark:text-white">{slot.title}</h3>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-500 dark:text-slate-400">
          {slot.subtitle}
        </p>
      </div>
      <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800/80">
        <span className="text-[11.5px] text-slate-400">当前在线示范 · 透明标注身份</span>
        {external ? (
          <a
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors ${theme.cta}`}
          >
            <span>{slot.ctaLabel || "立即访问"}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        ) : (
          <Link
            href={safeHref}
            className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors ${theme.cta}`}
          >
            <span>{slot.ctaLabel || "立即查看"}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>
    </div>
  );
}

export function AdvertisePage() {
  const { data: adsData, isLoading: adsLoading } = useQuery({
    queryKey: ["public-ads"],
    queryFn: () => fetchPublicAds(),
    staleTime: 60_000,
  });

  const [domain, setDomain] = useState("");
  const [placement, setPlacement] = useState("第三方站点技术认证入驻（开票/合同/SLA 核验）");
  const [targetUrl, setTargetUrl] = useState("");
  const [contact, setContact] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
    ticketId: string;
    message: string;
    mailtoHref: string;
    githubHref: string;
  } | null>(null);

  const { data: shieldPolicy } = useQuery({
    queryKey: ["public-shield-policy"],
    queryFn: fetchPublicShieldPolicy,
    staleTime: 60_000,
  });

  const liveEmail = shieldPolicy?.businessContact?.email || SUBMIT_EMAIL;
  const liveQq = shieldPolicy?.businessContact?.qqGroup || QQ_GROUP;
  const liveWechat = shieldPolicy?.businessContact?.wechat || "";
  const liveTelegram = shieldPolicy?.businessContact?.telegram || "";

  const liveSlots = (adsData?.slots ?? []).filter((s) => s.placement === "hero_spotlight");

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanDom = domain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/[/?#].*$/, "")
      .replace(/\.$/, "");
    if (!cleanDom || !cleanDom.includes(".")) {
      setError("请填写真实站点域名（例如 example.com）");
      return;
    }
    if (!contact.trim()) {
      setError("请填写联系回执方式（邮箱 / 微信 / QQ / Telegram）以便核验确认");
      return;
    }

    const fullNote = [
      `申请类型：${placement}`,
      targetUrl.trim() ? `目标落地页：${targetUrl.trim()}` : "",
      note.trim() ? `资质与合作说明：${note.trim()}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    setSubmitting(true);
    try {
      const resp = await fetch("/api/v1/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "认证与合作",
          domain: cleanDom,
          pricing: targetUrl.trim(),
          ratio: "",
          contact: contact.trim(),
          note: fullNote,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        ticketId?: string;
        message?: string;
      };
      if (!resp.ok || !data.ok || !data.ticketId) {
        setError(data.error || `提交失败（HTTP ${resp.status}）`);
        return;
      }

      const subject = `[认证与合作] ${cleanDom} (${data.ticketId})`;
      const md = [
        `## [认证与合作] ${cleanDom}`,
        `- **工单编号**：\`${data.ticketId}\``,
        `- **申请类型**：${placement}`,
        `- **站点域名**：\`${cleanDom}\``,
        ...(targetUrl.trim() ? [`- **参考链接**：${targetUrl.trim()}`] : []),
        `- **联系方式**：${contact.trim()}`,
        "",
        fullNote,
      ].join("\n");

      setReceipt({
        ticketId: data.ticketId,
        message: data.message || `已收到认证 / 合作申请 ${data.ticketId}`,
        mailtoHref: `mailto:${SUBMIT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(md)}`,
        githubHref: `${GITHUB_ISSUES_URL}?title=${encodeURIComponent(subject)}&body=${encodeURIComponent(md)}`,
      });
    } catch {
      setError("网络请求失败，请稍后重试或直接通过下方邮箱 / QQ 群联系。");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1120px] space-y-6 pb-8">
      {/* Hero Banner — Refocused around Studio Billing & Free Claim / Tech Certification FIRST */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs sm:p-7 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="max-w-2xl">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-[12px] font-semibold text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              团队开票 · 免费技术认证 · 克制透明合作
            </div>
            <h1 className="mt-3 text-[24px] font-bold tracking-tight text-slate-900 sm:text-[28px] dark:text-white">
              小团队统一账单开票 · 第三方站点免费认领与认证合作
            </h1>
            <p className="mt-2 text-[14px] leading-relaxed text-slate-600 dark:text-slate-300">
              RelayPrice 持续追踪全网{" "}
              <strong className="font-semibold text-slate-800 dark:text-slate-100">22,320 家</strong>收录站点、
              <strong className="font-semibold text-slate-800 dark:text-slate-100">4,351 家</strong>公开比价与{" "}
              <strong className="font-semibold text-slate-800 dark:text-slate-100">13,605 款</strong>模型价格。
              我们优先服务 <strong className="font-semibold text-slate-800 dark:text-slate-100">1–20 人研发团队统一开票</strong>{" "}
              与 <strong className="font-semibold text-slate-800 dark:text-slate-100">第三方正规站点免费认领及技术认证</strong>；
              商业展示位仅在严守「不卖自然排名」前提下克制择优开放。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/business"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-[13px] font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700"
            >
              <Building2 className="h-4 w-4" /> 企业采购：统一账单与开票 →
            </Link>
            <Link
              href="/governance"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-[13px] font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <ShieldCheck className="h-4 w-4 text-blue-600 dark:text-blue-400" /> 治理与中立宪章
            </Link>
            <Link
              href="/admin"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-[12.5px] font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-white hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              <Database className="h-3.5 w-3.5" /> 站长后台
            </Link>
          </div>
        </div>

        {/* Verified Platform Metrics */}
        <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-100 pt-5 sm:grid-cols-4 dark:border-slate-800">
          <div className="rounded-xl bg-slate-50/80 px-3.5 py-2.5 dark:bg-slate-950/60">
            <div className="text-[11.5px] text-slate-500">全库收录站点</div>
            <div className="mt-0.5 text-[18px] font-bold text-slate-900 tnum dark:text-white">22,320 家</div>
          </div>
          <div className="rounded-xl bg-slate-50/80 px-3.5 py-2.5 dark:bg-slate-950/60">
            <div className="text-[11.5px] text-slate-500">公开结构化比价</div>
            <div className="mt-0.5 text-[18px] font-bold text-blue-600 tnum dark:text-blue-400">4,351 家</div>
          </div>
          <div className="rounded-xl bg-slate-50/80 px-3.5 py-2.5 dark:bg-slate-950/60">
            <div className="text-[11.5px] text-slate-500">实时追踪模型</div>
            <div className="mt-0.5 text-[18px] font-bold text-slate-900 tnum dark:text-white">13,605 款</div>
          </div>
          <div className="rounded-xl bg-slate-50/80 px-3.5 py-2.5 dark:bg-slate-950/60">
            <div className="text-[11.5px] text-slate-500">自然排序商业加权</div>
            <div className="mt-0.5 text-[18px] font-bold text-emerald-600 tnum dark:text-emerald-400">0%（严格隔离）</div>
          </div>
        </div>
      </section>

      {/* Section 1 (Primary): Two Priority Tracks — Studio Unified Billing & Free Claim / Tech Certification */}
      <section className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {/* Track 1: Small Team Unified Billing & VAT Invoice */}
        <div className="flex flex-col justify-between rounded-2xl border border-emerald-200/85 bg-gradient-to-br from-emerald-50/45 via-white to-white p-6 shadow-xs dark:border-emerald-900/60 dark:from-emerald-950/25 dark:via-slate-900 dark:to-slate-900">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100/90 px-2.5 py-0.5 text-[11.5px] font-semibold text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
              <Building2 className="h-3.5 w-3.5" />
              优先服务 01 · 面向研发团队与工作室
            </div>
            <h2 className="mt-3 text-[18px] font-bold text-slate-900 dark:text-white">
              小团队统一账单开票（1–20 人研发 / 外包 / 创业公司）
            </h2>
            <p className="mt-2 text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
              不做大厂冗长招投标，专门解决 1–20 人敏捷研发团队的 3 个财务与稳定性痛点：一张增值税专票/普票入账、一个统一账单管理所有程序员用量、主备通道不断线。
            </p>
            <ul className="mt-3.5 space-y-2 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>月耗 ¥1,000 起即可发起方案评估，支持在线测算并一键打印采购参考单给老板 / 财务审批。</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>统一对公账户充值 + 月度 PDF/Excel 对账单，合作正规企业主体合规开票（具体税点与 SLA 按合同核定）。</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>自营 Agentied API 与 Odys API 双透明通道互为主备，也可与全网第三方认证站并排对比。</span>
              </li>
            </ul>
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t border-emerald-200/60 pt-4 dark:border-emerald-900/50">
            <Link
              href="/business"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-emerald-700"
            >
              <FileCheck2 className="h-3.5 w-3.5" />
              测算团队账单与开票方案 →
            </Link>
            <button
              type="button"
              onClick={() => appStore.openInquiryModal("enterprise", "advertise-studio")}
              className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-white px-3.5 py-2 text-[12.5px] font-semibold text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
            >
              直接预约开票对接
            </button>
          </div>
        </div>

        {/* Track 2: Third-Party Free Claim & Technical Certification */}
        <div className="flex flex-col justify-between rounded-2xl border border-blue-200/85 bg-gradient-to-br from-blue-50/45 via-white to-white p-6 shadow-xs dark:border-blue-900/60 dark:from-blue-950/25 dark:via-slate-900 dark:to-slate-900">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-100/90 px-2.5 py-0.5 text-[11.5px] font-semibold text-blue-800 dark:bg-blue-900/60 dark:text-blue-200">
              <BadgeCheck className="h-3.5 w-3.5" />
              优先服务 02 · 面向正规第三方服务商
            </div>
            <h2 className="mt-3 text-[18px] font-bold text-slate-900 dark:text-white">
              第三方站点免费认领 &amp; 技术认证入驻
            </h2>
            <p className="mt-2 text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
              认领站点与基础收录完全免费。商务与技术认证入驻仅用于核验稳定性、开票与书面合同资质以进入「企业合规 / 生产主力」筛选池，不出售自然排名。
            </p>
            <ul className="mt-3.5 space-y-2 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                <span>免费认领站点后可核对计费分组说明、修正抓取口径偏差，并可针对误判提交治理申诉。</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                <span>通过企业开票与书面合同核验后，登记「可开票」徽章并与平台自营同台参与公开比价。</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                <span>透明返佣（Affiliate）仅限站方同域名外跳、强制标示「合作」且 0% 参与排序算法计算。</span>
              </li>
            </ul>
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-blue-200/60 pt-4 dark:border-blue-900/50">
            <Link
              href="/merchant"
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-blue-700"
            >
              免费站长认领 <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              href="/governance"
              className="inline-flex items-center gap-1 rounded-xl border border-blue-200 bg-white px-3.5 py-2 text-[12.5px] font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300"
            >
              查看治理与认证标准
            </Link>
            <a
              href="#partner-apply"
              className="inline-flex items-center gap-1 text-[12px] font-semibold text-slate-600 hover:text-blue-600 dark:text-slate-300"
            >
              提交认证入驻 ↓
            </a>
          </div>
        </div>
      </section>

      {/* Section 2: Strict Editorial Firewall & Neutrality Promise */}
      <section className="rounded-2xl border border-emerald-200/80 bg-emerald-50/40 p-5 sm:p-6 dark:border-emerald-900/60 dark:bg-emerald-950/20">
        <div className="flex flex-wrap items-center justify-between gap-2 text-emerald-800 dark:text-emerald-300">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5" />
            <h2 className="text-[16px] font-bold">中立红线与透明合作准则</h2>
          </div>
          <Link
            href="/governance"
            className="text-[12.5px] font-semibold text-emerald-700 hover:underline dark:text-emerald-300"
          >
            阅读完整平台治理与透明度宪章 →
          </Link>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {AD_RULES.map((r) => (
            <div
              key={r.title}
              className="rounded-xl border border-emerald-200/60 bg-white/90 p-4 dark:border-emerald-900/50 dark:bg-slate-900/80"
            >
              <div className="text-[14px] font-semibold text-slate-900 dark:text-white">{r.title}</div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                {r.desc}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Section 3 (Secondary / Selective): Transparent Non-Ranking Commercial Display Cooperation */}
      <section className="space-y-4 rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="h-4.5 w-4.5 text-slate-500 dark:text-slate-400" />
              <h2 className="text-[16.5px] font-bold text-slate-900 dark:text-white">
                择优开放的透明展示位说明（完全不影响自然排序）
              </h2>
            </div>
            <p className="mt-1 text-[12.5px] leading-relaxed text-slate-500 dark:text-slate-400">
              我们不靠强推广告位创收：以下展示位当前优先用于平台自营透明示范（<strong>Agentied API</strong> 与{" "}
              <strong>Odys API</strong>），仅对通过技术认证且长期高稳的第三方站点择优评估合作，并强制与自然比价榜单物理分离。
            </p>
          </div>
          <Link
            href="/"
            className="inline-flex items-center gap-1 text-[12.5px] font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            回到首页查看展示规范 <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {/* Live Transparent Demonstration Preview */}
        {adsLoading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {[0, 1].map((i) => (
              <div
                key={i}
                className="h-[144px] animate-pulse rounded-2xl border border-slate-200 bg-slate-50 p-5 dark:border-slate-800 dark:bg-slate-950"
              />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {liveSlots.map((slot) => (
              <LiveSponsorPreviewCard key={slot.id} slot={slot} />
            ))}
          </div>
        )}

        {/* Calm Display Format Specs */}
        <div className="grid grid-cols-1 gap-4 pt-1 md:grid-cols-3">
          {PLACEMENT_SPECS.map((sp) => {
            const theme = getAdAccentTheme(sp.accent);
            return (
              <div
                key={sp.id}
                className="flex flex-col justify-between rounded-xl border border-slate-200/80 bg-slate-50/55 p-4 dark:border-slate-800 dark:bg-slate-950/45"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${theme.badge}`}>
                      {sp.badge}
                    </span>
                    <span className="text-[11.5px] font-medium text-slate-500">{sp.slots}</span>
                  </div>
                  <h3 className="mt-2.5 text-[14.5px] font-bold text-slate-900 dark:text-white">
                    {sp.name}
                  </h3>
                  <div className="mt-0.5 font-mono text-[10.5px] text-slate-400">placement: {sp.code}</div>
                  <p className="mt-2 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                    {sp.desc}
                  </p>
                  <ul className="mt-2.5 space-y-1 border-t border-slate-200/70 pt-2.5 text-[12px] text-slate-600 dark:border-slate-800 dark:text-slate-300">
                    {sp.features.map((f) => (
                      <li key={f} className="flex items-start gap-1.5">
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPlacement(`透明展示合作评估：${sp.name} (${sp.code})`);
                    document.getElementById("partner-apply")?.scrollIntoView({ behavior: "smooth" });
                  }}
                  className="mt-3.5 w-full rounded-xl border border-slate-200 bg-white py-1.5 text-[12px] font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  了解准入条件与合作评估 ↓
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 4: Certification / Cooperation Inquiry Form & Direct Contacts */}
      <section id="partner-apply" className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs lg:col-span-2 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2">
            <BadgeCheck className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
            <h2 className="text-[16.5px] font-bold text-slate-900 dark:text-white">
              在线提交技术认证入驻 / 透明合作申请
            </h2>
          </div>
          <p className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">
            提交后生成公开可追踪工单编号；认证核验通过后自动写入平台治理审计日志，不收取自然排名费。
          </p>

          {receipt ? (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-900 dark:bg-emerald-950/35">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="h-4.5 w-4.5" />
                {receipt.message}
              </div>
              <p className="mt-1.5 text-[12.5px] text-emerald-700/90 dark:text-emerald-300/90">
                工单号：
                <code className="rounded bg-white px-1.5 py-0.5 font-mono text-emerald-900 dark:bg-slate-900 dark:text-emerald-200">
                  {receipt.ticketId}
                </code>
                ，如需补充企业开票资质或加速核验，可直接发邮件或进群报工单号。
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <a
                  href={receipt.mailtoHref}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[12.5px] font-medium text-white hover:bg-emerald-700"
                >
                  <Mail className="h-3.5 w-3.5" /> 发送邮件补充材料
                </a>
                <a
                  href={receipt.githubHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-[12.5px] font-medium text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> 同步至 GitHub 工单
                </a>
                <button
                  type="button"
                  onClick={() => setReceipt(null)}
                  className="rounded-lg px-2.5 py-1.5 text-[12px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  再提交一条
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300">
                    中转站域名 <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder="如 api.example.com"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-[13.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300">
                    申请与合作类型
                  </label>
                  <select
                    value={placement}
                    onChange={(e) => setPlacement(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-[13.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="第三方站点技术认证入驻（开票/合同/SLA 核验）">
                      第三方站点技术认证入驻（开票/合同/SLA 核验）
                    </option>
                    <option value="第三方透明返佣合作 (Affiliate)">第三方透明返佣合作 (Affiliate)</option>
                    <option value="透明展示合作评估：首页顶部精选展示位 (hero_spotlight)">
                      透明展示合作评估：首页顶部精选展示位 (hero_spotlight)
                    </option>
                    <option value="透明展示合作评估：主表原生合作提示条 (inline_feed)">
                      透明展示合作评估：主表原生合作提示条 (inline_feed)
                    </option>
                    <option value="透明展示合作评估：顶部滚动精选轮播位 (marquee_featured)">
                      透明展示合作评估：顶部滚动精选轮播位 (marquee_featured)
                    </option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300">
                    公开价格页或落地链接（可选）
                  </label>
                  <input
                    type="url"
                    value={targetUrl}
                    onChange={(e) => setTargetUrl(e.target.value)}
                    placeholder="https://example.com/"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-[13.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300">
                    联系方式（微信 / QQ / 邮箱 / TG）<span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={contact}
                    onChange={(e) => setContact(e.target.value)}
                    placeholder="如 wx / email@example.com"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-[13.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300">
                  开票/合同资质、稳定性说明或合作备注（可选）
                </label>
                <textarea
                  rows={3}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="例如：支持对公签约与增值税专票，主营 DeepSeek / Claude，近 30 天在线率稳定，希望申请进入企业合规对比池..."
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-[13.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              {error && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-[13.5px] font-semibold text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-60"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {submitting ? "正在提交申请..." : "提交认证 / 合作申请"}
              </button>
            </form>
          )}
        </div>

        {/* Direct Contact Sidebar */}
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-[14.5px] font-bold text-slate-900 dark:text-white">官方直联通道</h3>
            <div className="mt-3.5 space-y-3 text-[13px]">
              <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="text-[11.5px] text-slate-500">官方认证与合作邮箱</div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <a
                    href={`mailto:${liveEmail}`}
                    className="font-mono font-semibold text-blue-600 hover:underline dark:text-blue-400"
                  >
                    {liveEmail}
                  </a>
                  <button
                    type="button"
                    onClick={() => copyText("email", liveEmail)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    {copiedId === "email" ? (
                      <Check className="h-3 w-3 text-emerald-600" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedId === "email" ? "已复制" : "复制"}
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="text-[11.5px] text-slate-500">官方交流 QQ 群</div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">{liveQq}</span>
                  <button
                    type="button"
                    onClick={() => copyText("qq", liveQq)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    {copiedId === "qq" ? (
                      <Check className="h-3 w-3 text-emerald-600" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedId === "qq" ? "已复制" : "复制"}
                  </button>
                </div>
              </div>

              {liveWechat && (
                <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 p-3 dark:border-emerald-900/50 dark:bg-emerald-950/30">
                  <div className="text-[11.5px] text-emerald-700 dark:text-emerald-300">对接微信</div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">
                      {liveWechat}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText("wechat", liveWechat)}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-white px-2 py-0.5 text-[11px] text-emerald-700 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
                    >
                      {copiedId === "wechat" ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedId === "wechat" ? "已复制" : "复制"}
                    </button>
                  </div>
                </div>
              )}

              {liveTelegram && (
                <div className="rounded-xl border border-sky-100 bg-sky-50/60 p-3 dark:border-sky-900/50 dark:bg-sky-950/30">
                  <div className="text-[11.5px] text-sky-700 dark:text-sky-300">对接 Telegram</div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">
                      {liveTelegram}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText("tg", liveTelegram)}
                      className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-white px-2 py-0.5 text-[11px] text-sky-700 dark:border-sky-800 dark:bg-slate-900 dark:text-sky-300"
                    >
                      {copiedId === "tg" ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedId === "tg" ? "已复制" : "复制"}
                    </button>
                  </div>
                </div>
              )}

              {/* Studio Billing Shortcut */}
              <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/65 p-3.5 dark:border-emerald-900/60 dark:bg-emerald-950/30">
                <div className="text-[12.5px] font-bold text-emerald-950 dark:text-emerald-100">
                  1–20 人研发团队 · 统一账单与增值税开票
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-emerald-900/80 dark:text-emerald-200/85">
                  一个统一账户汇总程序员用量 + 月度 PDF/Excel 对账单 + 合作正规企业主体合规开票（月耗 ¥1,000 起可评估）。
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <Link
                    href="/business"
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-emerald-700"
                  >
                    测算方案单 →
                  </Link>
                  <button
                    type="button"
                    onClick={() => appStore.openInquiryModal("enterprise", "advertise")}
                    className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-[12px] font-semibold text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
                  >
                    预约开票对接
                  </button>
                </div>
              </div>

              {/* Honest ¥199/yr Membership & Neutral Appeal Shortcut */}
              <div className="rounded-xl border border-blue-200/80 bg-blue-50/60 p-3.5 dark:border-blue-900/60 dark:bg-blue-950/30">
                <div className="flex items-center gap-1.5 text-[12px] font-bold text-slate-900 dark:text-white">
                  <Crown className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                  {MEMBERSHIP_PLAN.name} {MEMBERSHIP_PLAN.price} &amp; 站点中立申诉
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                  多站并用的开发者可用 Vault 全量盯梢预警与快照存档；被误判站点可申请中立实测复核。
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <Link
                    href="/membership"
                    className="rounded-lg bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-blue-700"
                  >
                    查看会员权益 →
                  </Link>
                  <button
                    type="button"
                    onClick={() => appStore.openInquiryModal("whitelist", "advertise")}
                    className="rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300"
                  >
                    提交站点申诉
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-4 border-t border-slate-100 pt-3.5 text-[12px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
              尚未收录或希望先免费认领站点？请前往{" "}
              <Link href="/submit" className="font-medium text-blue-600 hover:underline dark:text-blue-400">
                免费提交收录 ↗
              </Link>{" "}
              或{" "}
              <Link href="/merchant" className="font-medium text-blue-600 hover:underline dark:text-blue-400">
                站长认领 ↗
              </Link>
              。
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
