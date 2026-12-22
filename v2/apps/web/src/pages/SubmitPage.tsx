import { V3WorkspaceFrame, V3PageHeader, V3Toolbar } from "../components/V3Primitives";
import { SponsoredTestNotice } from "../components/SponsoredTestNotice";
import { useRef, useState, type FormEvent } from "react";
import { Link } from "wouter";
import {
  AlertCircle,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileCode2,
  KeyRound,
  Loader2,
  Mail,
  Megaphone,
  Send,
} from "lucide-react";

const SUBMIT_EMAIL = "submit@agentied.work";
const GITHUB_ISSUES_URL = "https://github.com/Guoz7/relay_price/issues/new";
const OWNER_QQ = "547366488";
const QQ_GROUP = "132871458";
const BOT_UA = "Mozilla/5.0 (compatible; RelayPriceBot/1.0; +https://agentied.work/about/)";

const PUBLIC_SCHEMA_EXAMPLE = JSON.stringify(
  {
    success: true,
    data: {
      currency: "CNY",
      // 每个金额以人民币 / 百万 Token 计价
      price_unit: "per_1m_tokens",
      updated_at: "2026-12-08T00:00:00+08:00",
      models: [
        {
          group_name: "default",
          model_name: "deepseek-v4.1-flash",
          input_price: 1.0,
          output_price: 4.0,
          cache_input_price: 0.2,
        },
        {
          group_name: "default",
          model_name: "claude-sonnet-5",
          input_price: 18.0,
          output_price: 90.0,
        },
      ],
    },
  },
  null,
  2,
);

const KIND_OPTIONS = [
  { value: "收录", label: "申请收录 / 升级公开报价" },
  { value: "供Key实测认证", label: "站长申请免费公开送测（仅登记意向，勿填 Key）" },
  { value: "纠错", label: "数据纠错 / 异动复测" },
  { value: "实测申请", label: "申请进入复测队列" },
  { value: "广告位合作", label: "广告位出租 / 品牌合作咨询" },
  { value: "下架", label: "要求下架" },
];

const PUBLIC_CONTACT_PLACEHOLDER = "站内私密留存，请通过站内工单编号核对";

function makeClientIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `sub_${crypto.randomUUID()}`;
  }
  return `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function SubmitPage() {
  const [kind, setKind] = useState(() => {
    if (typeof window === "undefined") return "收录";
    const k = new URLSearchParams(window.location.search).get("kind")?.trim() || "";
    return KIND_OPTIONS.some((o) => o.value === k) ? k : "收录";
  });
  const [domain, setDomain] = useState(() => {
    if (typeof window === "undefined") return "";
    return (new URLSearchParams(window.location.search).get("domain") || "").trim().slice(0, 120);
  });
  const [pricing, setPricing] = useState("");
  const [ratio, setRatio] = useState("");
  const [contact, setContact] = useState("");
  const [note, setNote] = useState("");

  const idempotencyKeyRef = useRef<string>(makeClientIdempotencyKey());
  const rotateIdempotencyKey = () => {
    idempotencyKeyRef.current = makeClientIdempotencyKey();
  };

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
    mode: "queued_online";
    ticketId: string;
    message: string;
    publicMarkdown: string;
    mailtoHref: string;
    githubHref: string;
  } | null>(null);
  const [offlineDraft, setOfflineDraft] = useState<{
    publicMarkdown: string;
    mailtoHref: string;
    githubHref: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copyText = async (id: string, text: string) => {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      setCopyError("复制失败，请手动选中文本复制");
    }
  };

  const normalizeInputDomain = () =>
    domain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/[/?#].*$/, "")
      .replace(/\.$/, "");

  // Public template strictly omits private contact details so email/QQ never leak into public GitHub Issues.
  const buildPublicMarkdown = (cleanDom: string, ticketId?: string) => {
    const lines = [
      `## [${kind}] ${cleanDom}`,
      ...(ticketId ? [`- **工单编号**：\`${ticketId}\``] : []),
      `- **请求类型**：${kind}`,
      `- **站点域名**：\`${cleanDom}\``,
      ...(pricing.trim() ? [`- **价格接口地址**：${pricing.trim()}`] : []),
      ...(ratio.trim() ? [`- **自报充值比例**：${ratio.trim()} 元 / 1 美元额度`] : []),
      `- **联系回执方式**：${PUBLIC_CONTACT_PLACEHOLDER}`,
      "",
      "### 备注与客观证据",
      note.trim() || "（未补充）",
      "",
      `> 提交来源：https://agentied.work/submit`,
    ];
    return lines.join("\n");
  };

  const buildEmailMarkdown = (cleanDom: string, ticketId?: string) => {
    const lines = [
      `[${kind}] ${cleanDom}`,
      ...(ticketId ? [`工单编号：${ticketId}`] : ["状态：离线邮件提交（未经过在线队列）"]),
      `请求类型：${kind}`,
      `站点域名：${cleanDom}`,
      ...(pricing.trim() ? [`价格接口地址：${pricing.trim()}`] : []),
      ...(ratio.trim() ? [`自报充值比例：${ratio.trim()} 元 / 1 美元额度`] : []),
      ...(contact.trim() ? [`联系回执方式：${contact.trim()}`] : []),
      "",
      "备注与客观证据：",
      note.trim() || "（未补充）",
    ];
    return lines.join("\n");
  };

  const generateOfflineFallback = () => {
    const cleanDom = normalizeInputDomain();
    if (!cleanDom || !cleanDom.includes(".")) {
      setError("请先填写真实公网站点域名（例如 example.com）再生成离线模板");
      return;
    }
    const publicMd = buildPublicMarkdown(cleanDom);
    const emailMd = buildEmailMarkdown(cleanDom);
    const subject = `[${kind}] ${cleanDom}`;
    setOfflineDraft({
      publicMarkdown: publicMd,
      mailtoHref: `mailto:${SUBMIT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(emailMd)}`,
      githubHref: `${GITHUB_ISSUES_URL}?title=${encodeURIComponent(subject)}&body=${encodeURIComponent(publicMd)}`,
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setCopyError(null);
    setOfflineDraft(null);

    const cleanDom = normalizeInputDomain();
    if (!cleanDom || !cleanDom.includes(".")) {
      setError("请填写真实公网站点域名（例如 example.com）");
      return;
    }

    setSubmitting(true);
    try {
      const resp = await fetch("/api/v1/submit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKeyRef.current,
        },
        body: JSON.stringify({
          kind,
          domain: cleanDom,
          pricing: pricing.trim(),
          ratio: ratio.trim(),
          contact: contact.trim(),
          note: note.trim(),
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        accepted?: boolean;
        receiptState?: string;
        error?: string;
        ticketId?: string;
        message?: string;
      };

      if (
        !resp.ok ||
        data.ok !== true ||
        data.accepted !== true ||
        data.receiptState !== "queued_d1" ||
        !data.ticketId
      ) {
        setReceipt(null);
        setError(
          data.error || "收件服务暂时不可用，工单未入队，请保留当前内容稍后重试",
        );
        return;
      }

      const publicMd = buildPublicMarkdown(cleanDom, data.ticketId);
      const emailMd = buildEmailMarkdown(cleanDom, data.ticketId);
      const subject = `[${kind}] ${cleanDom} (${data.ticketId})`;
      const mailtoHref = `mailto:${SUBMIT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(emailMd)}`;
      const githubHref = `${GITHUB_ISSUES_URL}?title=${encodeURIComponent(subject)}&body=${encodeURIComponent(publicMd)}`;

      setReceipt({
        mode: "queued_online",
        ticketId: data.ticketId,
        message: data.message || `已入队工单 ${data.ticketId}`,
        publicMarkdown: publicMd,
        mailtoHref,
        githubHref,
      });
      rotateIdempotencyKey();
    } catch {
      setReceipt(null);
      setError("收件服务暂时不可用，工单未入队，请保留当前内容稍后重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <V3WorkspaceFrame className="min-w-0 tnum">
      <V3PageHeader title="提交收录 / 纠错" subtitle="免费提交公开报价、纠错证据或合作申请。" />
      <SponsoredTestNotice compact />
      <V3Toolbar><nav aria-label="提交指南" className="flex flex-wrap gap-2 text-xs">
          {[
            ["#criteria", "① 收录标准"],
            ["#schema", "② 价格格式"],
            ["#waf", "③ WAF 放行"],
            ["#sub-form", "④ 在线提交"],
            ["#sponsor", "⑤ 广告位合作"],
            ["#probe", "⑥ 免费公开送测"],
          ].map(([href, label]) => (
            <a
              key={href}
              href={href}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-blue-600"
            >
              {label}
            </a>
          ))}
      </nav></V3Toolbar>

      {/* Merchant Portal Callout */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 min-w-0 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-start gap-3">
          <Building2 className="mt-0.5 h-5 w-5 shrink-0 text-blue-600 dark:text-blue-400" />
          <div className="text-sm text-slate-700 dark:text-slate-200">
            <p className="font-semibold text-slate-900 dark:text-white">
              我是中转站站长，想认领站点并发布限时优惠 / 维护公告？
            </p>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
              前往商家入驻中心完成域名所有权实时机检（支持 <code className="font-mono">.well-known</code> / DNS TXT / 公告栏），签约反掉包契约后即可在线管理。
            </p>
          </div>
        </div>
        <Link
          href="/merchant"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700"
        >
          前往商家入驻中心 <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      {/* Section 1: Criteria */}
      <section
        id="criteria"
        className="p-6 min-w-0 border-b border-slate-100 dark:border-slate-800"
      >
        <h2 className="text-base font-bold text-slate-900 dark:text-white">一、收录与分层标准</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <div className="p-4 min-w-0 border-b border-slate-100 dark:border-slate-800">
            <div className="text-xs font-bold text-slate-500">Stage 0 · 仅建档案</div>
            <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">不参与比价与打分</div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              返回 401/403（需登录或 WAF 拦截）的已知站点仅保留基础档案；站长放行只读接口后自动升级。
            </p>
          </div>
          <div className="p-4 min-w-0 border-b border-slate-100 dark:border-slate-800">
            <div className="text-xs font-bold text-blue-600 dark:text-blue-400">Stage 1 · 公开校验</div>
            <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">评级严格封顶 B 级</div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              价格接口无需登录即可只读 GET 访问，计价单位明确且至少含 3 个已定价型号；公益/福利分组与常规组默认隔离。
            </p>
          </div>
          <div className="p-4 min-w-0 border-b border-slate-100 dark:border-slate-800">
            <div className="text-xs font-bold text-emerald-600 dark:text-emerald-400">Stage 2 · 独立复核</div>
            <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">独立自费实测评定</div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              仅由本站独立自费探针与真实账单核验评定，与收录申请、纠错及站长送测完全分开，不承诺评级。
            </p>
          </div>
        </div>
        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
          我们绝不登录、不破解、不绕过任何验证码或防火墙。完整评分公式见{" "}
          <Link href="/about" className="font-medium text-blue-600 hover:underline dark:text-blue-400">
            评分与计价方法 →
          </Link>
        </p>
      </section>

      {/* Section 2: Pricing Schemas */}
      <section
        id="schema"
        className="p-6 min-w-0 border-b border-slate-100 dark:border-slate-800"
      >
        <div className="flex items-center gap-2">
          <FileCode2 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">二、支持的公开价格格式</h2>
        </div>
        <div className="mt-3 overflow-x-auto min-w-0 border-b border-slate-100 dark:border-slate-800">
          <table className="w-full min-w-[540px] text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold">系统</th>
                <th className="px-3.5 py-2.5 font-semibold">默认地址</th>
                <th className="px-3.5 py-2.5 font-semibold">解析说明</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
              <tr>
                <td className="px-3.5 py-2.5 font-semibold">New API</td>
                <td className="px-3.5 py-2.5 font-mono text-[11px]">/api/pricing</td>
                <td className="px-3.5 py-2.5">按「模型倍率 × 分组倍率 × 公开充值比例」换算，支持嵌套结构、多分组展开与分档表达式。</td>
              </tr>
              <tr>
                <td className="px-3.5 py-2.5 font-semibold">One API（旧版）</td>
                <td className="px-3.5 py-2.5 font-mono text-[11px]">/api/pricing</td>
                <td className="px-3.5 py-2.5">支持 ModelRatio / CompletionRatio / ModelFixedPrice / GroupRatio。</td>
              </tr>
              <tr>
                <td className="px-3.5 py-2.5 font-semibold">VoAPI</td>
                <td className="px-3.5 py-2.5 font-mono text-[11px]">/api/pricing</td>
                <td className="px-3.5 py-2.5">支持 data.group_info 与 data.model_info[].price_info。</td>
              </tr>
              <tr>
                <td className="px-3.5 py-2.5 font-semibold">自报报价格式</td>
                <td className="px-3.5 py-2.5 font-mono text-[11px]">/api/public/pricing</td>
                <td className="px-3.5 py-2.5">适合自研系统，直接返回每百万 token 的 CNY 或 USD 价格。</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="mt-4">
          <div className="mb-1.5 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>
              自报报价示例：价格单位为每百万 Token。
            </span>
            <button
              type="button"
              onClick={() => copyText("schema", PUBLIC_SCHEMA_EXAMPLE)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              {copiedId === "schema" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
              {copiedId === "schema" ? "已复制" : "复制 JSON"}
            </button>
          </div>
          <pre className="overflow-x-auto rounded-xl bg-slate-950 p-3.5 font-mono text-[11.5px] leading-relaxed text-slate-100">
            {PUBLIC_SCHEMA_EXAMPLE}
          </pre>
        </div>
      </section>

      {/* Section 3: WAF */}
      <section
        id="waf"
        className="p-6 min-w-0 border-b border-slate-100 dark:border-slate-800"
      >
        <h2 className="text-base font-bold text-slate-900 dark:text-white">三、开了 Cloudflare / WAF 或关闭了匿名价格页？</h2>
        <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          遇到 401/403 或人机质询时我们只记为 Stage 0 未公开报价，绝不尝试绕过。想升级进比价表，任选其一即可：
        </p>
        <ol className="mt-3 list-decimal space-y-2.5 pl-5 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
          <li>
            <strong>放行我们的只读 User-Agent</strong>：在 WAF 规则中仅对 <code className="font-mono">/api/status</code> 与{" "}
            <code className="font-mono">/api/pricing</code> 两个 GET 路径放行（每日 1–2 次刷新，单次 2–3 请求）：
            <div className="mt-1.5 flex items-center justify-between gap-2 px-3 py-2 font-mono text-[11px] text-slate-800 dark:text-slate-200 min-w-0 border-b border-slate-100 dark:border-slate-800">
              <span className="truncate">{BOT_UA}</span>
              <button
                type="button"
                onClick={() => copyText("ua", BOT_UA)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-sans font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                {copiedId === "ua" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                {copiedId === "ua" ? "已复制" : "复制"}
              </button>
            </div>
          </li>
          <li>
            <strong>提供独立只读报价地址</strong>：例如 <code className="font-mono">https://api.example.com/api/pricing</code> 或静态{" "}
            <code className="font-mono">public-schema</code> JSON，无需放行整站。
          </li>
          <li>
            <strong>New API 站长</strong>：确认后台未关闭匿名访问价格页；若前台与 API 分域部署，提交时备注 API 域名即可。
          </li>
        </ol>
      </section>

      {/* Section 4: Interactive Online + Dual-Channel Form */}
      <section
        id="sub-form"
        className="p-6 min-w-0 border-b border-slate-100 dark:border-slate-800"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">四、提交收录 / 纠错 / 合作工单</h2>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span>站长 QQ：</span>
              <strong className="font-mono text-slate-800 dark:text-slate-200">{OWNER_QQ}</strong>
              <button
                type="button"
                onClick={() => copyText("ownerQq", OWNER_QQ)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                {copiedId === "ownerQq" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                {copiedId === "ownerQq" ? "已复制" : "复制 QQ"}
              </button>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span>QQ 交流群：</span>
              <strong className="font-mono text-slate-800 dark:text-slate-200">{QQ_GROUP}</strong>
              <button
                type="button"
                onClick={() => copyText("qq", QQ_GROUP)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                {copiedId === "qq" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                {copiedId === "qq" ? "已复制" : "复制群号"}
              </button>
            </span>
          </div>
        </div>
        <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
          支持<strong>直接在线提交工单</strong>（即时生成编号），同时自动生成标准 Markdown，方便继续通过邮箱{" "}
          <code className="font-mono">{SUBMIT_EMAIL}</code> 或 GitHub Issue 补充截图与证据。
        </p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-300">请求类型</span>
              <select
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value);
                  rotateIdempotencyKey();
                }}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                {KIND_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-300">
                站点域名 <span className="text-rose-500">*</span>
              </span>
              <input
                type="text"
                required
                value={domain}
                onChange={(e) => {
                  setDomain(e.target.value);
                  rotateIdempotencyKey();
                }}
                placeholder="例如 example.com"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-300">价格接口地址（选填）</span>
              <input
                type="text"
                value={pricing}
                onChange={(e) => {
                  setPricing(e.target.value);
                  rotateIdempotencyKey();
                }}
                placeholder="https://example.com/api/pricing"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-300">充值比例（元 / $1 额度）</span>
              <input
                type="text"
                value={ratio}
                onChange={(e) => {
                  setRatio(e.target.value);
                  rotateIdempotencyKey();
                }}
                placeholder="例如 1 或 7.2"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-300">回执联系（仅站内私密留存，选填）</span>
              <input
                type="text"
                value={contact}
                onChange={(e) => {
                  setContact(e.target.value);
                  rotateIdempotencyKey();
                }}
                placeholder="方便通知处理结果"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </label>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-300">备注与客观证据</span>
            <textarea
              rows={4}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                rotateIdempotencyKey();
              }}
              placeholder="系统类型、分组说明、纠错页面链接、接口返回原文或时间戳证据等（请勿在此处粘贴明文 API Key）"
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </label>

          {error && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300"
            >
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {copyError && (
            <div className="text-xs text-rose-600 dark:text-rose-400">{copyError}</div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-60"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              {submitting ? "正在提交..." : "在线提交工单"}
            </button>

            <button
              type="button"
              onClick={generateOfflineFallback}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Mail className="h-3.5 w-3.5" /> 改为离线邮件 / Issue 提交
            </button>
          </div>

          {receipt && (
            <div className="space-y-3 border-t border-emerald-200/80 pt-4 min-w-0 dark:border-emerald-900/60">
              <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>在线已入队</span>
                <code className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[11.5px] text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200">
                  {receipt.ticketId}
                </code>
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-300">{receipt.message}</p>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={receipt.mailtoHref}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <Mail className="h-3.5 w-3.5" /> 用邮件补充材料
                </a>
                <a
                  href={receipt.githubHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> 同步公开 GitHub Issue（不含联系方式）
                </a>
                <button
                  type="button"
                  onClick={() => copyText("md", receipt.publicMarkdown)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  {copiedId === "md" ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedId === "md" ? "已复制公开模板" : "复制公开模板"}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100">
                {receipt.publicMarkdown}
              </pre>
            </div>
          )}

          {offlineDraft && !receipt && (
            <div className="space-y-3 border-t border-amber-200/80 pt-4 min-w-0 dark:border-amber-900/60">
              <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-amber-800 dark:text-amber-300">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>离线模板（未入站内队列，需手动发邮件或提交 GitHub Issue）</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={offlineDraft.mailtoHref}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
                >
                  <Mail className="h-3.5 w-3.5" /> 通过邮件发送
                </a>
                <a
                  href={offlineDraft.githubHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> 打开公开 GitHub Issue（不含联系方式）
                </a>
                <button
                  type="button"
                  onClick={() => copyText("offline-md", offlineDraft.publicMarkdown)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  {copiedId === "offline-md" ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedId === "offline-md" ? "已复制模板" : "复制公开模板"}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100">
                {offlineDraft.publicMarkdown}
              </pre>
            </div>
          )}
        </form>
      </section>

      {/* Section 5: Sponsor */}
      <section
        id="sponsor"
        className="p-6 min-w-0 border-b border-slate-100 dark:border-slate-800"
      >
        <div className="flex items-center gap-2">
          <Megaphone className="h-4 w-4 text-amber-500" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">五、广告位出租与品牌合作说明</h2>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          本站面向合规中转站、AI 客户端工具及算力服务开放透明推广位（首页黄金推荐位与精选信息流），用于补贴实测探针与服务器成本，并严格执行 <strong>4 条编辑红线</strong>：
        </p>
        <ol className="mt-2.5 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
          <li><strong>公开可查、拒绝造假站</strong>：必须为公开可查且无造假 / 降智红牌记录的站点；</li>
          <li><strong>显著标注赞助身份</strong>：所有推广位统一显著标注「赞助 / 广告」，不伪装成自然榜单或编辑推荐；</li>
          <li><strong>绝不干涉评分与排序</strong>：广告合作与靠谱分、Stage 1/2 分层封顶及自然排序完全隔离；</li>
          <li><strong>触发风控立即下架</strong>：若后续探针或公开复核检出造假、降智或长期失联，立即下架推广位。</li>
        </ol>
      </section>

      {/* Section 6: Probe Key */}
      <section
        id="probe"
        className="p-6 min-w-0 border-b border-slate-100 dark:border-slate-800"
      >
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            六、站长申请免费公开送测（不承诺评级）
          </h2>
        </div>
        <ul className="mt-2.5 list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
          <li>
            <strong>先提交域名与分组，勿填 Key</strong>：请在上方表单登记域名与拟测分组，<strong>切勿在表单、邮件或 Issue 中粘贴明文 API Key</strong>。
          </li>
          <li>
            <strong>隔离交接与限额</strong>：完成域名权属认领并确认公开范围后，再通过隔离渠道交接指定分组、低额度（建议 ¥5–¥20）、短期可撤销的无管理权限测试 Key。
          </li>
          <li>
            <strong>结果边界</strong>：报告将明确标注「站长送测」，如实公示成功与失败结果，不承诺评级，不进入实付核验与自然排名计算；站长可随时吊销 Key 退出。
          </li>
        </ul>
      </section>
    </V3WorkspaceFrame>
  );
}
