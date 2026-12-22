import { V3WorkspaceFrame, V3PageHeader, V3KpiStrip } from "../components/V3Primitives";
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
  Database,
  ExternalLink,
  FileCheck2,
  Layers,
  Loader2,
  Mail,
  Send,
  ShieldCheck,
} from "lucide-react";
import { fetchPublicAds, fetchPublicShieldPolicy, type AdSlotItem } from "../lib/api";
import { appStore } from "../lib/store";
import { buildSelfOpUrl } from "../lib/utm";
import { getAdAccentTheme, normalizeAdHref } from "../components/HomeShowcaseDeck";

const SUBMIT_EMAIL = "submit@agentied.work";
const GITHUB_ISSUES_URL = "https://github.com/Guoz7/relay_price/issues/new";
const OWNER_QQ = "547366488";
const QQ_GROUP = "132871458";

const PLACEMENT_SPECS = [
  {
    id: "hero_spotlight",
    name: "首页顶部精选展示位",
    code: "hero_spotlight",
    slots: "至多 2 席",
    badge: "透明标注 · 择优开放",
    accent: "blue",
    desc: "位于首页指挥条下方、主比价表上方，强制标注「官方试运行 / 推广」，与下方自然排序列表完全隔离。",
    features: [
      "当前仅用于官方试运行通道透明示范（agentied.top）与规则展示",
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
    desc: "所有官方试运行与商业合作席位均明确标注「官方试运行 / 合作伙伴 / 推广」，让开发者一眼区分客观评测与合作信息。",
  },
  {
    title: "稳定性与验真准入门槛",
    desc: "展示位仅择优接受 30 天在线率健康、无降智/造假/跑路风险记录的正规站点；合作期若监测到异常可随时暂停。",
  },
  {
    title: "克制商业化，公信力优先",
    desc: "平台现阶段优先做好自营通道、实测工具与第三方免费技术认证，不激进兜售早期广告位。",
  },
];

function LiveSponsorPreviewCard({ slot }: { slot: AdSlotItem }) {
  const theme = getAdAccentTheme(slot.accent);
  const { href, external } = normalizeAdHref(slot.targetUrl);
  const safeHref = external
    ? buildSelfOpUrl(href, "advertise_preview", { content: slot.stationDomain ?? undefined })
    : href;
  return (
    <div className="relative flex flex-col justify-between overflow-hidden rounded-xl border border-slate-200/85 bg-white p-4 pl-5 shadow-xs transition-all hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900">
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
              {PLACEMENT_SPECS.find((item) => item.id === slot.placement)?.name ?? "合作展示位"}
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
    <V3WorkspaceFrame className="min-w-0 tnum">
      <V3PageHeader title="认证与合作" subtitle="站点可免费认领并申请技术认证。商业展示与自然排名分开。" />
      <div className="flex flex-wrap gap-2 px-4 py-2 text-xs">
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
      <V3KpiStrip items={[
        { label: "基础认领", value: "免费" },
        { label: "商业展示", value: "标注推广" },
        { label: "自然排名", value: "独立评分" },
        { label: "首页精选位", value: adsData ? liveSlots.length : "—" },
      ]} />

      {/* Section 1 (Primary): Two Priority Tracks — Studio Unified Billing & Free Claim / Tech Certification */}
      <section className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {/* Track 1: Small Team Unified Billing & VAT Invoice */}
        <div className="flex flex-col justify-between p-4 sm:p-5 min-w-0 border-b border-slate-100 dark:border-slate-800">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100/90 px-2.5 py-0.5 text-[11.5px] font-semibold text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
              <Building2 className="h-3.5 w-3.5" />
              优先服务 01 · 面向研发团队与工作室
            </div>
            <h2 className="mt-3 text-[18px] font-bold text-slate-900 dark:text-white">
              企业对公采购 · 统一账单与开票（研发 / 外包 / 创业公司）
            </h2>
            <p className="mt-2 text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
              按月汇总成员用量。签约前书面确认收款主体、发票类型和对账周期。
            </p>
            <ul className="mt-3.5 space-y-2 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>¥1k–1w / ¥1w–5w / ¥5w+ 三档按月采购量洽谈，可先在自营 API 查看实时公开价表并小额试跑，再按书面协议对公签约。</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>规范对公签约，收款与开票三流一致，月度对账单（具体开票主体、税点与 SLA 以正式书面协议为准）。</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>官方试运行通道（agentied.top，DeepSeek 1:1 人民币按量）按公开报价档案透明计费，可与全网第三方认证站并排对比。</span>
              </li>
            </ul>
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t border-emerald-200/60 pt-4 dark:border-emerald-900/50">
            <Link
              href="/business"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-emerald-700"
            >
              <FileCheck2 className="h-3.5 w-3.5" />
              查看团队采购与开票说明 →
            </Link>
            <button
              type="button"
              onClick={() => appStore.openInquiryModal("enterprise", "advertise-studio", null)}
              className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-white px-3.5 py-2 text-[12.5px] font-semibold text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
            >
              直接预约开票对接
            </button>
          </div>
        </div>

        {/* Track 2: Third-Party Free Claim & Technical Certification */}
        <div className="flex flex-col justify-between p-4 sm:p-5 min-w-0 border-b border-slate-100 dark:border-slate-800">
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
      <section className="p-5 sm:p-6 min-w-0 border-b border-slate-100 dark:border-slate-800">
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
              className="p-4 min-w-0 border-b border-slate-100 dark:border-slate-800"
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
      <section className="space-y-4 p-6 min-w-0 border-b border-slate-100 dark:border-slate-800">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="h-4.5 w-4.5 text-slate-500 dark:text-slate-400" />
              <h2 className="text-[16.5px] font-bold text-slate-900 dark:text-white">
                择优开放的透明展示位说明（完全不影响自然排序）
              </h2>
            </div>
            <p className="mt-1 text-[12.5px] leading-relaxed text-slate-500 dark:text-slate-400">
              我们不靠强推广告位创收：以下展示位当前仅用于官方试运行通道透明示范（<strong>agentied.top</strong>），仅对通过技术认证且长期高稳的第三方站点择优评估合作，并强制与自然比价榜单物理分离。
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
                className="h-[144px] animate-pulse motion-reduce:animate-none p-5 min-w-0 border-b border-slate-100 dark:border-slate-800"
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
                className="flex flex-col justify-between p-4 min-w-0 border-b border-slate-100 dark:border-slate-800"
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
                    setPlacement(`透明展示合作评估：${sp.name}`);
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
        <div className="p-6 lg:col-span-2 min-w-0 border-b border-slate-100 dark:border-slate-800">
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
            <div className="mt-4 p-4 min-w-0 border-b border-slate-100 dark:border-slate-800">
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
                    <option value="透明展示合作评估：首页顶部精选展示位">
                      透明展示合作评估：首页顶部精选展示位
                    </option>
                    <option value="透明展示合作评估：主表原生合作提示条">
                      透明展示合作评估：主表原生合作提示条
                    </option>
                    <option value="透明展示合作评估：顶部滚动精选轮播位">
                      透明展示合作评估：顶部滚动精选轮播位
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
          <div className="p-5 min-w-0 border-b border-slate-100 dark:border-slate-800">
            <h3 className="text-[14.5px] font-bold text-slate-900 dark:text-white">官方直联通道</h3>
            <div className="mt-3.5 space-y-3 text-[13px]">
              <div className="p-3 min-w-0 border-b border-slate-100 dark:border-slate-800">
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

              <div className="p-3 min-w-0 border-b border-slate-100 dark:border-slate-800">
                <div className="text-[11.5px] text-slate-500">站长直连 QQ</div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">{OWNER_QQ}</span>
                  <button
                    type="button"
                    onClick={() => copyText("ownerQq", OWNER_QQ)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    {copiedId === "ownerQq" ? (
                      <Check className="h-3 w-3 text-emerald-600" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedId === "ownerQq" ? "已复制" : "复制"}
                  </button>
                </div>
              </div>

              <div className="p-3 min-w-0 border-b border-slate-100 dark:border-slate-800">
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
                <div className="p-3 min-w-0 border-b border-slate-100 dark:border-slate-800">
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
                <div className="p-3 min-w-0 border-b border-slate-100 dark:border-slate-800">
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
              <div className="p-3.5 min-w-0 border-b border-slate-100 dark:border-slate-800">
                <div className="text-[12.5px] font-bold text-emerald-950 dark:text-emerald-100">
                  企业对公采购 · 统一账单与增值税开票
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-emerald-900/80 dark:text-emerald-200/85">
                  一个统一账户汇总程序员用量 + 月度对账单 + 规范对公签约与开票（按月采购量分三档洽谈，工作日内专人响应）。
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <Link
                    href="/business"
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-emerald-700"
                  >
                    团队采购说明 →
                  </Link>
                  <button
                    type="button"
                    onClick={() => appStore.openInquiryModal("enterprise", "advertise", null)}
                    className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-[12px] font-semibold text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
                  >
                    预约开票对接
                  </button>
                </div>
              </div>

              {/* Live evidence plaza & neutral appeal shortcut */}
              <div className="p-3.5 min-w-0 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-1.5 text-[12px] font-bold text-slate-900 dark:text-white">
                  <ShieldCheck className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                  实测证据流 &amp; 站点中立申诉
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                  仅收录锚定站点的结构化实测与实充证据；被误判站点可申请中立实测复核。
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <Link
                    href="/community"
                    className="rounded-lg bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-blue-700"
                  >
                    查看实测证据流 →
                  </Link>
                  <button
                    type="button"
                    onClick={() => appStore.openInquiryModal("whitelist", "advertise", null)}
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
    </V3WorkspaceFrame>
  );
}
