import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertCircle,
  ArrowUpRight,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  Database,
  ExternalLink,
  Layers,
  Loader2,
  Mail,
  Megaphone,
  Send,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { fetchPublicAds, fetchPublicShieldPolicy, type AdSlotItem } from "../lib/api";
import { appStore } from "../lib/store";
import { getAdAccentTheme, normalizeAdHref } from "../components/HomeShowcaseDeck";

const SUBMIT_EMAIL = "submit@agentied.work";
const GITHUB_ISSUES_URL = "https://github.com/Guoz7/relay_price/issues/new";
const QQ_GROUP = "132871458";

const PLACEMENT_SPECS = [
  {
    id: "hero_spotlight",
    name: "首页顶部黄金推荐位",
    code: "hero_spotlight",
    slots: "共 2 席",
    badge: "首屏核心曝光",
    accent: "blue",
    desc: "位于首页指挥条正下方、比价主表正上方，1440px 与 1024px 笔记本首屏 100% 完整可见，直接触达选站第一决策点。",
    features: [
      "展示品牌角标、主副标题、官网域名与专属 CTA 按钮",
      "支持配置专属折扣码 / 邀请码一键复制徽标",
      "支持 5 种高质感色带与按档期自动上下线",
    ],
  },
  {
    id: "inline_feed",
    name: "比价主表原生插屏赞助条",
    code: "inline_feed",
    slots: "共 1 席",
    badge: "高转化穿插位",
    accent: "amber",
    desc: "精准穿插在首页主比价表第 5 名与第 6 名之间，贴合用户在比完前排价格后准备选站开测的转化瞬间。",
    features: [
      "原生横向视觉条，不打断浏览节奏但具备高辨识度",
      "适合重点推荐优惠活动、免费体验额度或专属套餐",
      "清晰标注合作身份，透明合规不引发用户反感",
    ],
  },
  {
    id: "marquee_featured",
    name: "顶部滚动多站高亮位",
    code: "marquee_featured",
    slots: "多席轮播",
    badge: "动态持续曝光",
    accent: "emerald",
    desc: "在首页顶部「实时高稳精选滚动」16 站动画卡片流中获得优先展示与视觉高亮，支持用户一键直开小窗或进详情页。",
    features: [
      "与真实实时报价、30 天在线率与响应速度联动展示",
      "鼠标悬停自动暂停，方便用户细看价格并一键开窗试水",
      "适合高稳定、低延迟的口碑站点持续强化品牌心智",
    ],
  },
];

const AD_RULES = [
  {
    title: "严守客观独立红线",
    desc: "广告席位与自然榜单排序完全物理隔离。付费合作绝不修改综合评分、实测结果或人为拔高自然排名。",
  },
  {
    title: "强制透明标示身份",
    desc: "所有自营与商业合作席位均明确标注「自营主力 / 合作推荐 / 赞助」，让开发者清楚区分广告与客观评测。",
  },
  {
    title: "稳定性与验真准入门槛",
    desc: "商业投放仅接受 30 天在线率健康、无风险隔离（降智/造假/跑路）记录的站点；若合作期出现异常可随时暂停。",
  },
  {
    title: "真实转化与自营优先",
    desc: "站内统一支持 /go 签名外跳与转化计数；当前首页黄金位优先展示自营主力 Agentied API 与 Odys API，并开放后续排期预约。",
  },
];

function LiveSponsorPreviewCard({ slot }: { slot: AdSlotItem }) {
  const theme = getAdAccentTheme(slot.accent);
  const { href, external } = normalizeAdHref(slot.targetUrl);
  return (
    <div className="relative flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-200/85 bg-white p-4 pl-5 shadow-xs transition-all hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900">
      <span className={`absolute inset-y-0 left-0 w-1 ${theme.ribbon}`} aria-hidden="true" />
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className={`inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-[11px] font-semibold ${theme.badge}`}>
              {slot.badge}
            </span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              {slot.placement}
            </span>
          </div>
          {slot.stationDomain && (
            <span className="font-mono text-[11.5px] text-slate-400 dark:text-slate-500">{slot.stationDomain}</span>
          )}
        </div>
        <h3 className="mt-2.5 text-[15.5px] font-semibold text-slate-900 dark:text-white">{slot.title}</h3>
        <p className="mt-1.5 text-[13px] leading-relaxed text-slate-500 dark:text-slate-400">{slot.subtitle}</p>
      </div>
      <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800/80">
        <span className="text-[11.5px] text-slate-400">当前在线展示 · 优先级 #{slot.priority}</span>
        {external ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors ${theme.cta}`}
          >
            <span>{slot.ctaLabel || "立即访问"}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        ) : (
          <Link
            href={href}
            className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors ${theme.cta}`}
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
  const [placement, setPlacement] = useState("首页顶部黄金推荐位 (hero_spotlight)");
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
      setError("请填写联系回执方式（邮箱 / 微信 / QQ / Telegram）以便排期确认");
      return;
    }

    const fullNote = [
      `意向席位：${placement}`,
      targetUrl.trim() ? `目标落地页：${targetUrl.trim()}` : "",
      note.trim() ? `投放说明与优惠亮点：${note.trim()}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    setSubmitting(true);
    try {
      const resp = await fetch("/api/v1/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "广告位合作",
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

      const subject = `[广告位合作] ${cleanDom} (${data.ticketId})`;
      const md = [
        `## [广告位合作] ${cleanDom}`,
        `- **工单编号**：\`${data.ticketId}\``,
        `- **意向席位**：${placement}`,
        `- **站点域名**：\`${cleanDom}\``,
        ...(targetUrl.trim() ? [`- **落地链接**：${targetUrl.trim()}`] : []),
        `- **联系方式**：${contact.trim()}`,
        "",
        fullNote,
      ].join("\n");

      setReceipt({
        ticketId: data.ticketId,
        message: data.message || `已收到广告合作申请 ${data.ticketId}`,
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
      {/* Hero Banner */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs sm:p-7 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="max-w-2xl">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-[12px] font-semibold text-blue-700 dark:bg-blue-950/70 dark:text-blue-300">
              <Megaphone className="h-3.5 w-3.5" />
              RelayPrice 商业合作与广告投放说明
            </div>
            <h1 className="mt-3 text-[24px] font-bold tracking-tight text-slate-900 sm:text-[28px] dark:text-white">
              精准触达高意向 AI API 开发者与中转站采购决策者
            </h1>
            <p className="mt-2 text-[14px] leading-relaxed text-slate-500 dark:text-slate-400">
              RelayPrice 覆盖全网 <strong className="font-semibold text-slate-700 dark:text-slate-200">22,320 家</strong>收录站点、
              <strong className="font-semibold text-slate-700 dark:text-slate-200">4,351 家</strong>公开实时比价与{" "}
              <strong className="font-semibold text-slate-700 dark:text-slate-200">13,605 款</strong>模型价格。
              我们坚持「广告透明标示 + 独立客观评测」双轨制，优先展示自营主力服务，并向合规高稳的优质站点开放排期。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href="#ad-apply"
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-[13.5px] font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
            >
              <Sparkles className="h-4 w-4" /> 预约广告排期
            </a>
            <Link
              href="/admin"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[13px] font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-white hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              <Database className="h-3.5 w-3.5" /> 站长管理广告位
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
            <div className="text-[11.5px] text-slate-500">点击与转化追踪</div>
            <div className="mt-0.5 text-[18px] font-bold text-emerald-600 dark:text-emerald-400">/go 实时统计</div>
          </div>
        </div>
      </section>

      {/* Section 1: Currently Active Self-Operated / Featured Slots */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-[17px] font-bold text-slate-900 dark:text-white">当前首页黄金推荐位展示（实时直连）</h2>
            <p className="mt-0.5 text-[13px] text-slate-500 dark:text-slate-400">
              当前优先展示团队自营的 <strong>Agentied API</strong> 与 <strong>Odys API</strong>，真实数据与落地页可立即体验。
            </p>
          </div>
          <Link href="/" className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-600 hover:underline dark:text-blue-400">
            回到首页查看实际效果 <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {adsLoading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {[0, 1].map((i) => (
              <div key={i} className="h-[156px] animate-pulse rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {liveSlots.map((slot) => (
              <LiveSponsorPreviewCard key={slot.id} slot={slot} />
            ))}
          </div>
        )}
      </section>

      {/* Section 2: Ad Placement Formats */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Layers className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
          <h2 className="text-[17px] font-bold text-slate-900 dark:text-white">全站 3 大商业投放席位</h2>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {PLACEMENT_SPECS.map((sp) => {
            const theme = getAdAccentTheme(sp.accent);
            return (
              <div
                key={sp.id}
                className="flex flex-col justify-between rounded-2xl border border-slate-200/85 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${theme.badge}`}>{sp.badge}</span>
                    <span className="text-[12px] font-semibold text-slate-500">{sp.slots}</span>
                  </div>
                  <h3 className="mt-3 text-[15.5px] font-bold text-slate-900 dark:text-white">{sp.name}</h3>
                  <div className="mt-1 font-mono text-[11px] text-slate-400">placement: {sp.code}</div>
                  <p className="mt-2 text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">{sp.desc}</p>
                  <ul className="mt-3 space-y-1.5 border-t border-slate-100 pt-3 text-[12.5px] text-slate-600 dark:border-slate-800 dark:text-slate-300">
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
                    setPlacement(`${sp.name} (${sp.code})`);
                    document.getElementById("ad-apply")?.scrollIntoView({ behavior: "smooth" });
                  }}
                  className="mt-4 w-full rounded-xl border border-slate-200 bg-slate-50 py-2 text-[12.5px] font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:bg-blue-950/60"
                >
                  咨询此席位排期 ↓
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 3: Strict Editorial Firewall & Admission Criteria */}
      <section className="rounded-2xl border border-emerald-200/80 bg-emerald-50/40 p-5 sm:p-6 dark:border-emerald-900/60 dark:bg-emerald-950/20">
        <div className="flex flex-wrap items-center justify-between gap-2 text-emerald-800 dark:text-emerald-300">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5" />
            <h2 className="text-[16px] font-bold">投放准入与客观中立承诺</h2>
          </div>
          <Link
            href="/governance"
            className="text-[12.5px] font-semibold text-emerald-700 hover:underline dark:text-emerald-300"
          >
            阅读平台治理与透明度宪章 →
          </Link>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {AD_RULES.map((r) => (
            <div key={r.title} className="rounded-xl border border-emerald-200/60 bg-white/90 p-4 dark:border-emerald-900/50 dark:bg-slate-900/80">
              <div className="text-[14px] font-semibold text-slate-900 dark:text-white">{r.title}</div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">{r.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Section 3.5: Transparent Third-Party Affiliate & Business Certification */}
      <section className="rounded-2xl border border-blue-200/80 bg-white p-5 shadow-xs sm:p-6 dark:border-blue-900/60 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              透明返佣与资质核验机制
            </div>
            <h2 className="mt-2 text-[17px] font-bold text-slate-900 dark:text-white">
              第三方返佣（Affiliate）与商务认证入驻
            </h2>
            <p className="mt-1.5 text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
              <strong className="font-semibold text-slate-900 dark:text-white">
                商务认证入驻仅用于核验稳定性、开票与合同资质以进入生产/企业场景池，不出售自然排名；返佣合作透明标注且不影响算法分。
              </strong>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/sla"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[12px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              自营与开票说明 →
            </Link>
            <button
              type="button"
              onClick={() => appStore.openInquiryModal("business", "advertise-partner")}
              className="rounded-xl bg-blue-600 px-3.5 py-2 text-[12px] font-semibold text-white hover:bg-blue-700"
            >
              申请返佣或商务认证
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="flex items-center gap-2">
              <span className="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                合作
              </span>
              <h3 className="text-[14px] font-bold text-slate-900 dark:text-white">第三方返佣（Affiliate）合作</h3>
            </div>
            <ul className="mt-2 space-y-1.5 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
              <li>• 支持在站内安全外跳链接中绑定同域名返佣参数（仅限站方主域或子域，严格防跨站跳转）。</li>
              <li>• 所有返佣合作站在全站列表与详情页强制展示「合作」标识，不隐藏商业关系。</li>
              <li>• 返佣比例与是否合作完全不参与综合性价比与自然榜单计算，预警或故障同样如实公示。</li>
            </ul>
          </div>
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
            <div className="flex items-center gap-2">
              <span className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                可开票
              </span>
              <h3 className="text-[14px] font-bold text-slate-900 dark:text-white">商务认证入驻（企业 / 生产场景核验）</h3>
            </div>
            <ul className="mt-2 space-y-1.5 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
              <li>• 面向可提供对公签约、增值税发票与书面 SLA 文档的正规第三方服务商开放资质核验。</li>
              <li>• 通过核验后登记「可开票」等合规标签并进入「企业合规」场景筛选池，与平台自营同台透明对比。</li>
              <li>• 认证记录自动写入公开治理审计日志；若后续出现长期故障或违约记录，平台有权撤销认证标识。</li>
            </ul>
          </div>
        </div>
      </section>

      {/* Section 4: Cooperation Inquiry Form & Direct Contacts */}
      <section id="ad-apply" className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs lg:col-span-2 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4.5 w-4.5 text-blue-600" />
            <h2 className="text-[16.5px] font-bold text-slate-900 dark:text-white">在线提交广告位排期申请</h2>
          </div>
          <p className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">
            提交后自动生成合作工单编号，确认站点稳定性达标后即可通过后台即时上线展示。
          </p>

          {receipt ? (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-900 dark:bg-emerald-950/35">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="h-4.5 w-4.5" />
                {receipt.message}
              </div>
              <p className="mt-1.5 text-[12.5px] text-emerald-700/90 dark:text-emerald-300/90">
                工单号：<code className="rounded bg-white px-1.5 py-0.5 font-mono text-emerald-900 dark:bg-slate-900 dark:text-emerald-200">{receipt.ticketId}</code>
                ，如需加急排期可直接发邮件或进群报工单号。
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <a
                  href={receipt.mailtoHref}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[12.5px] font-medium text-white hover:bg-emerald-700"
                >
                  <Mail className="h-3.5 w-3.5" /> 发送邮件加速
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
                  <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300">意向广告席位</label>
                  <select
                    value={placement}
                    onChange={(e) => setPlacement(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-[13.5px] focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="首页顶部黄金推荐位 (hero_spotlight)">首页顶部黄金推荐位 (hero_spotlight)</option>
                    <option value="比价主表原生插屏赞助条 (inline_feed)">比价主表原生插屏赞助条 (inline_feed)</option>
                    <option value="顶部滚动多站高亮位 (marquee_featured)">顶部滚动多站高亮位 (marquee_featured)</option>
                    <option value="全站组合投放包">全站组合投放包</option>
                    <option value="第三方返佣合作 (Affiliate)">第三方返佣合作 (Affiliate)</option>
                    <option value="商务认证入驻（开票/合同/SLA 核验）">商务认证入驻（开票/合同/SLA 核验）</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300">目标跳转链接（可选）</label>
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
                  站点卖点、专属折扣码与期望排期（可选）
                </label>
                <textarea
                  rows={3}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="例如：主营 DeepSeek/Claude，支持支付宝与 0 元体验额度，希望投放 30 天..."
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
                {submitting ? "正在提交申请..." : "提交广告合作申请"}
              </button>
            </form>
          )}
        </div>

        {/* Direct Contact Sidebar */}
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-[14.5px] font-bold text-slate-900 dark:text-white">商务直联通道</h3>
            <div className="mt-3.5 space-y-3 text-[13px]">
              <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="text-[11.5px] text-slate-500">商务合作邮箱</div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <a href={`mailto:${liveEmail}`} className="font-mono font-semibold text-blue-600 hover:underline dark:text-blue-400">
                    {liveEmail}
                  </a>
                  <button
                    type="button"
                    onClick={() => copyText("email", liveEmail)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    {copiedId === "email" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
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
                    {copiedId === "qq" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                    {copiedId === "qq" ? "已复制" : "复制"}
                  </button>
                </div>
              </div>

              {liveWechat && (
                <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 p-3 dark:border-emerald-900/50 dark:bg-emerald-950/30">
                  <div className="text-[11.5px] text-emerald-700 dark:text-emerald-300">商务微信</div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">{liveWechat}</span>
                    <button
                      type="button"
                      onClick={() => copyText("wechat", liveWechat)}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-white px-2 py-0.5 text-[11px] text-emerald-700 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
                    >
                      {copiedId === "wechat" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                      {copiedId === "wechat" ? "已复制" : "复制"}
                    </button>
                  </div>
                </div>
              )}

              {liveTelegram && (
                <div className="rounded-xl border border-sky-100 bg-sky-50/60 p-3 dark:border-sky-900/50 dark:bg-sky-950/30">
                  <div className="text-[11.5px] text-sky-700 dark:text-sky-300">商务 Telegram</div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">{liveTelegram}</span>
                    <button
                      type="button"
                      onClick={() => copyText("tg", liveTelegram)}
                      className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-white px-2 py-0.5 text-[11px] text-sky-700 dark:border-sky-800 dark:bg-slate-900 dark:text-sky-300"
                    >
                      {copiedId === "tg" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                      {copiedId === "tg" ? "已复制" : "复制"}
                    </button>
                  </div>
                </div>
              )}

              <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/65 p-3.5 dark:border-emerald-900/60 dark:bg-emerald-950/30">
                <div className="text-[12.5px] font-bold text-emerald-950 dark:text-emerald-100">
                  企业与团队采购对接 · 合规对公咨询
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-emerald-900/80 dark:text-emerald-200/85">
                  面向研发团队、AI 工作室与企业客户：提供高稳多模型直采通道及合作资质主体对公采购咨询（月消耗 ¥2,000 起即可评估，具体开票类型与点位按采购方案与合同核定）。
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => appStore.openInquiryModal("enterprise", "advertise")}
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-emerald-700"
                  >
                    提交企业采购对接咨询
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-blue-200/80 bg-blue-50/60 p-3 dark:border-blue-900/60 dark:bg-blue-950/30">
                <div className="text-[12px] font-bold text-slate-900 dark:text-white">
                  Pro 专业版（¥29/月） & 市场稳定白名单
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                  无限解锁完整行情、Vault 收藏站点暗中涨价/掉线止损预警与激活码即时兑换；正规站点也可申请品牌白名单。
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => appStore.openInquiryModal("subscription", "advertise")}
                    className="rounded-lg bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-blue-700"
                  >
                    开通 Pro / 兑换激活码
                  </button>
                  <button
                    type="button"
                    onClick={() => appStore.openInquiryModal("whitelist", "advertise")}
                    className="rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300"
                  >
                    申请品牌白名单
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-4 border-t border-slate-100 pt-3.5 text-[12px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
              如果你的站点尚未接入公开比价或希望先通过免费实测认证，请先前往{" "}
              <Link href="/submit" className="font-medium text-blue-600 hover:underline dark:text-blue-400">
                提交收录与实测 ↗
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
