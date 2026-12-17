import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Megaphone,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

interface MerchantSummary {
  domain: string;
  brand_name: string;
  status: string;
  tier: string;
  method: string;
  verified_at: string;
  sla?: {
    no_tamper_pledge?: boolean;
    open_readonly_pricing?: boolean;
    probe_key_submitted?: boolean;
  };
  suspend_reason?: string;
}

interface MerchantRegistryResponse {
  ok: true;
  kv_enabled: boolean;
  verified_count: number;
  notice_count: number;
  pending_notice_count?: number;
  suspended_count: number;
  merchants: MerchantSummary[];
  suspended: string[];
}

export function MerchantPage() {
  const [tab, setTab] = useState<"claim" | "notice" | "registry">("claim");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Claim form state
  const [claimDomain, setClaimDomain] = useState("");
  const [brandName, setBrandName] = useState("");
  const [method, setMethod] = useState<"well_known_txt" | "dns_txt" | "status_notice">("well_known_txt");
  const [code, setCode] = useState("");
  const [qqGroup, setQqGroup] = useState("");
  const [telegram, setTelegram] = useState("");
  const [usageTier, setUsageTier] = useState("");
  const [statusUrl, setStatusUrl] = useState("");
  const [openPricing, setOpenPricing] = useState(true);
  const [probeKey, setProbeKey] = useState(false);
  const [pledge, setPledge] = useState(false);
  const [claimBusy, setClaimBusy] = useState<"init" | "verify" | null>(null);
  const [claimErr, setClaimErr] = useState<string | null>(null);
  const [challengeInfo, setChallengeInfo] = useState<{
    domain: string;
    code: string;
    marker: string;
    instructions: string;
  } | null>(null);
  const [claimResult, setClaimResult] = useState<{
    domain: string;
    manageToken: string | null;
    cli: string;
    kvSaved: boolean;
  } | null>(null);

  // Notice form state
  const [noticeDomain, setNoticeDomain] = useState("");
  const [noticeKind, setNoticeKind] = useState<"promo" | "free" | "charity" | "maintenance">("promo");
  const [noticeTitle, setNoticeTitle] = useState("");
  const [noticeDays, setNoticeDays] = useState(14);
  const [noticeCta, setNoticeCta] = useState("");
  const [manageToken, setManageToken] = useState("");
  const [noticeSummary, setNoticeSummary] = useState("");
  const [noticeBusy, setNoticeBusy] = useState(false);
  const [noticeErr, setNoticeErr] = useState<string | null>(null);
  const [noticeResult, setNoticeResult] = useState<{ id: string; cli: string } | null>(null);

  const { data: registry, refetch: refetchRegistry } = useQuery<MerchantRegistryResponse>({
    queryKey: ["merchant-registry"],
    queryFn: async () => {
      const r = await fetch("/api/v1/merchant");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return (await r.json()) as MerchantRegistryResponse;
    },
    staleTime: 60_000,
  });

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      // ignore
    }
  };

  const handleInitClaim = async () => {
    setClaimErr(null);
    setClaimResult(null);
    if (!claimDomain.trim()) {
      setClaimErr("请先填写需要认领的站点域名");
      return;
    }
    setClaimBusy("init");
    try {
      const r = await fetch("/api/v1/merchant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "init_claim", domain: claimDomain.trim(), method }),
      });
      const d = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        domain?: string;
        code?: string;
        marker?: string;
        instructions?: string;
      };
      if (!r.ok || !d.ok || !d.code || !d.marker) {
        setClaimErr(d.error || `生成挑战码失败（HTTP ${r.status}）`);
        return;
      }
      setCode(d.code);
      setChallengeInfo({
        domain: d.domain || claimDomain.trim(),
        code: d.code,
        marker: d.marker,
        instructions: d.instructions || "",
      });
    } catch {
      setClaimErr("网络请求失败，请稍后重试");
    } finally {
      setClaimBusy(null);
    }
  };

  const handleVerifyClaim = async (e: FormEvent) => {
    e.preventDefault();
    setClaimErr(null);
    setClaimResult(null);
    if (!claimDomain.trim()) {
      setClaimErr("请填写站点域名");
      return;
    }
    if (!code.trim()) {
      setClaimErr("请先点击「1. 生成挑战码」并将其部署到指定位置后再点机检");
      return;
    }
    if (!pledge) {
      setClaimErr("请先勾选合规反掉包契约");
      return;
    }
    setClaimBusy("verify");
    try {
      const r = await fetch("/api/v1/merchant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify_claim",
          domain: claimDomain.trim(),
          brand_name: brandName.trim(),
          method,
          code: code.trim(),
          qq_group: qqGroup.trim(),
          telegram: telegram.trim(),
          daily_usage_tier: usageTier,
          public_status_url: statusUrl.trim(),
          open_pricing: openPricing,
          probe_key: probeKey,
          no_tamper_pledge: pledge,
        }),
      });
      const d = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        domain?: string;
        manage_token?: string | null;
        cli_archive_cmd?: string;
        kv_saved?: boolean;
      };
      if (!r.ok || !d.ok) {
        setClaimErr(d.error || `所有权核验未通过（HTTP ${r.status}）`);
        return;
      }
      const dom = d.domain || claimDomain.trim();
      setClaimResult({
        domain: dom,
        manageToken: d.manage_token || null,
        cli: d.cli_archive_cmd || "",
        kvSaved: Boolean(d.kv_saved),
      });
      setNoticeDomain(dom);
      if (d.manage_token) setManageToken(d.manage_token);
      void refetchRegistry();
    } catch {
      setClaimErr("核验请求失败，请检查网络连接");
    } finally {
      setClaimBusy(null);
    }
  };

  const handlePublishNotice = async (e: FormEvent) => {
    e.preventDefault();
    setNoticeErr(null);
    setNoticeResult(null);
    if (!noticeDomain.trim() || !noticeTitle.trim() || !noticeSummary.trim()) {
      setNoticeErr("请完整填写已认领域名、活动标题与详情说明");
      return;
    }
    if (!manageToken.trim()) {
      setNoticeErr("请填写认领成功后颁发的商家管理令牌（agm_...）");
      return;
    }
    setNoticeBusy(true);
    try {
      const r = await fetch("/api/v1/merchant", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${manageToken.trim()}`,
        },
        body: JSON.stringify({
          action: "publish_notice",
          domain: noticeDomain.trim(),
          kind: noticeKind,
          title: noticeTitle.trim(),
          days: noticeDays,
          cta_url: noticeCta.trim(),
          summary: noticeSummary.trim(),
        }),
      });
      const d = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        notice?: { id: string };
        cli_archive_cmd?: string;
      };
      if (!r.ok || !d.ok) {
        setNoticeErr(d.error || `提交失败（HTTP ${r.status}）`);
        return;
      }
      setNoticeResult({
        id: d.notice?.id || "queued",
        cli: d.cli_archive_cmd || "",
      });
      void refetchRegistry();
    } catch {
      setNoticeErr("提交请求失败，请稍后重试");
    } finally {
      setNoticeBusy(false);
    }
  };

  const verifiedList = registry?.merchants ?? [];
  const suspendedList = registry?.suspended ?? [];

  return (
    <div className="min-w-0 space-y-3 pb-10">
      {/* Hero */}
      <section className="rounded-xl border border-slate-200/80 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-blue-600 dark:text-blue-400">
            <Building2 className="h-4 w-4" />
            <span>域名所有权实时机检 · 认领绝不干涉评分排序</span>
          </div>
          <Link href="/submit" className="text-xs font-semibold text-slate-500 hover:text-blue-600 dark:text-slate-400">
            ← 返回提交收录 / 纠错
          </Link>
        </div>
        <h1 className="mt-1.5 text-[20px] font-semibold leading-tight text-slate-900 sm:text-[22px] dark:text-white">
          商家入驻认领与活动管理中心
        </h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
          中转站站长可通过 <code className="font-mono">.well-known</code> 文件、DNS TXT 或公开公告栏实时机检域名所有权，认领档案并发布合规优惠/维护通知。
        </p>

        <div className="mt-4 grid grid-cols-3 gap-2.5 text-center text-xs">
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="text-lg font-bold text-emerald-600 tnum dark:text-emerald-400">
              {registry?.verified_count ?? 0}
            </div>
            <div className="text-slate-500 dark:text-slate-400">已认领站长</div>
          </div>
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="text-lg font-bold text-blue-600 tnum dark:text-blue-400">
              {(registry?.notice_count ?? 0) + (registry?.pending_notice_count ?? 0)}
            </div>
            <div className="text-slate-500 dark:text-slate-400">活动 / 待审公告</div>
          </div>
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="text-lg font-bold text-rose-600 tnum dark:text-rose-400">
              {registry?.suspended_count ?? 27}
            </div>
            <div className="text-slate-500 dark:text-slate-400">风控熔断冻结</div>
          </div>
        </div>
      </section>

      {/* 4 Neutrality Red-Lines */}
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["所有权机检", "仅接受 HTTPS / DNS 实时验签，杜绝冒名认领"],
          ["严守不改分", "七维评分、Stage 1 B 级封顶与自然排序完全独立"],
          ["同域链接锁", "每站最多 2 条生效、≤30 天、外链锁定同域 HTTPS"],
          ["造假即熔断", "触发 fake / suspect 红牌立即停权并全站公示"],
        ].map(([title, desc]) => (
          <div
            key={title}
            className="rounded-xl border border-slate-200/80 bg-white px-3.5 py-3 text-xs dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="font-bold text-slate-900 dark:text-white">{title}</div>
            <div className="mt-0.5 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">{desc}</div>
          </div>
        ))}
      </div>

      {/* Main Tab Card */}
      <section className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="grid grid-cols-3 border-b border-slate-200 bg-slate-50/80 p-1.5 text-xs font-bold dark:border-slate-800 dark:bg-slate-950/60">
          {(
            [
              ["claim", "① 域名所有权认领", ShieldCheck],
              ["notice", "② 发布活动 / 维护公告", Megaphone],
              ["registry", `③ 认领与熔断公示 (${verifiedList.length + suspendedList.length})`, ShieldAlert],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 transition-colors ${
                tab === id
                  ? "bg-white text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
                  : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </div>

        <div className="p-6">
          {tab === "claim" && (
            <form onSubmit={handleVerifyClaim} className="space-y-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                步骤：输入域名 → 点「1. 生成挑战码」→ 把挑战文本放到对应路径/DNS TXT → 点「2. 实时机检所有权」即刻完成云端认领并获得管理令牌。
              </p>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    站点域名 <span className="text-rose-500">*</span>
                  </span>
                  <input
                    type="text"
                    required
                    value={claimDomain}
                    onChange={(e) => setClaimDomain(e.target.value)}
                    placeholder="例如 your-relay.com"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">站点品牌名称</span>
                  <input
                    type="text"
                    value={brandName}
                    onChange={(e) => setBrandName(e.target.value)}
                    placeholder="展示名称（如 闪电API）"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">所有权验证方式</span>
                  <select
                    value={method}
                    onChange={(e) => setMethod(e.target.value as "well_known_txt" | "dns_txt" | "status_notice")}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="well_known_txt">方式 1：/.well-known/agentied-verify.txt（推荐）</option>
                    <option value="dns_txt">方式 2：DNS TXT 记录 _agentied-verify</option>
                    <option value="status_notice">方式 3：公开 /api/status 或 settings/public 公告栏</option>
                  </select>
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">挑战码</span>
                  <input
                    type="text"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="点击「1. 生成挑战码」自动获取"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </label>
              </div>

              {challengeInfo && (
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5 text-xs dark:border-blue-900/60 dark:bg-blue-950/35">
                  <div className="font-bold text-blue-900 dark:text-blue-200">请按下面说明放置验证标记（30 分钟有效）：</div>
                  <p className="mt-1 text-slate-700 dark:text-slate-300">{challengeInfo.instructions}</p>
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-slate-950 px-3 py-2 font-mono text-[11px] text-emerald-300">
                    <span className="truncate">{challengeInfo.marker}</span>
                    <button
                      type="button"
                      onClick={() => copyText("marker", challengeInfo.marker)}
                      className="inline-flex shrink-0 items-center gap-1 rounded bg-slate-800 px-2 py-0.5 font-sans text-[11px] font-semibold text-white hover:bg-slate-700"
                    >
                      {copiedId === "marker" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      {copiedId === "marker" ? "已复制" : "复制标记"}
                    </button>
                  </div>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">公开售后 QQ 群（选填）</span>
                  <input
                    type="text"
                    value={qqGroup}
                    onChange={(e) => setQqGroup(e.target.value)}
                    placeholder="仅填公开群号，勿填隐私信息"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">公开 Telegram 频道（选填）</span>
                  <input
                    type="text"
                    value={telegram}
                    onChange={(e) => setTelegram(e.target.value)}
                    placeholder="https://t.me/your_channel"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">自报日均用量（选填）</span>
                  <select
                    value={usageTier}
                    onChange={(e) => setUsageTier(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="">不公开</option>
                    <option value="lt_1m">日均 &lt; 100 万 Token</option>
                    <option value="1m_50m">日均 100 万 – 5,000 万 Token</option>
                    <option value="50m_500m">日均 5,000 万 – 5 亿 Token</option>
                    <option value="gt_500m">日均 5 亿+ Token（高并发大站）</option>
                  </select>
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">同域状态监控页（选填 HTTPS）</span>
                  <input
                    type="text"
                    value={statusUrl}
                    onChange={(e) => setStatusUrl(e.target.value)}
                    placeholder="https://status.your-relay.com/"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </label>
              </div>

              <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950/60">
                <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                  <input type="checkbox" checked={openPricing} onChange={(e) => setOpenPricing(e.target.checked)} />
                  已/将开放只读公开价格接口（申请 Stage 1 比价）
                </label>
                <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                  <input type="checkbox" checked={probeKey} onChange={(e) => setProbeKey(e.target.checked)} />
                  免费供测试 Key 接入 L4 定时探针（解锁 A/S 级）
                </label>
                <label className="flex items-start gap-2 font-medium text-slate-900 dark:text-white">
                  <input
                    type="checkbox"
                    required
                    checked={pledge}
                    onChange={(e) => setPledge(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <strong className="text-rose-600 dark:text-rose-400">合规反掉包契约 *</strong>：承诺不篡改模型响应、不隐藏降智/混池，若触发真伪/掉包红牌无条件接受自动熔断与证据公示。
                  </span>
                </label>
              </div>

              {claimErr && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{claimErr}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={claimBusy !== null}
                  onClick={handleInitClaim}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  {claimBusy === "init" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-blue-600" />}
                  1. 生成挑战码
                </button>
                <button
                  type="submit"
                  disabled={claimBusy !== null}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-blue-700 disabled:opacity-60"
                >
                  {claimBusy === "verify" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                  2. 实时机检所有权
                </button>
              </div>

              {claimResult && (
                <div className="space-y-2.5 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs dark:border-emerald-900/60 dark:bg-emerald-950/30">
                  <div className="flex items-center gap-2 font-bold text-emerald-800 dark:text-emerald-300">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>{claimResult.domain} 域名所有权核验通过！</span>
                  </div>
                  {claimResult.manageToken && (
                    <div className="space-y-1">
                      <div className="font-semibold text-amber-800 dark:text-amber-300">
                        请妥善保存下方商家管理令牌（仅展示一次，用于发布活动公告）：
                      </div>
                      <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-950 px-3 py-2 font-mono text-[11px] text-amber-300">
                        <span className="truncate">{claimResult.manageToken}</span>
                        <button
                          type="button"
                          onClick={() => copyText("tok", claimResult.manageToken || "")}
                          className="inline-flex shrink-0 items-center gap-1 rounded bg-slate-800 px-2 py-0.5 font-sans text-[11px] font-semibold text-white"
                        >
                          {copiedId === "tok" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                          {copiedId === "tok" ? "已复制" : "复制令牌"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </form>
          )}

          {tab === "notice" && (
            <form onSubmit={handlePublishNotice} className="space-y-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                发布前需完成「① 域名所有权认领」并持有 <code className="font-mono">agm_...</code> 管理令牌；系统自动校验同域外链、有效期（≤30 天）、配额（≤2 条）与违禁夸大词。
              </p>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    已认领域名 <span className="text-rose-500">*</span>
                  </span>
                  <input
                    type="text"
                    required
                    value={noticeDomain}
                    onChange={(e) => setNoticeDomain(e.target.value)}
                    placeholder="your-relay.com"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">通知类型</span>
                  <select
                    value={noticeKind}
                    onChange={(e) => setNoticeKind(e.target.value as "promo" | "free" | "charity" | "maintenance")}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="promo">限时优惠 / 充值赠送（promo）</option>
                    <option value="free">免费体验额度 / 签到送币（free）</option>
                    <option value="charity">公益算力扩容通知（charity）</option>
                    <option value="maintenance">上游线路升级 / 维护公告（maintenance）</option>
                  </select>
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block space-y-1 text-xs sm:col-span-2">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    活动标题（4–60 字）<span className="text-rose-500">*</span>
                  </span>
                  <input
                    type="text"
                    required
                    maxLength={60}
                    value={noticeTitle}
                    onChange={(e) => setNoticeTitle(e.target.value)}
                    placeholder="例如 Claude Code 分组限时 7 折，支持提示词缓存"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">有效天数（1–30 天）</span>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={noticeDays}
                    onChange={(e) => setNoticeDays(Math.max(1, Math.min(30, Number(e.target.value) || 14)))}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">同域跳转链接（选填 HTTPS）</span>
                  <input
                    type="text"
                    value={noticeCta}
                    onChange={(e) => setNoticeCta(e.target.value)}
                    placeholder="https://your-relay.com/topup"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </label>
                <label className="block space-y-1 text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    商家管理令牌 <span className="text-rose-500">*</span>
                  </span>
                  <div className="relative">
                    <KeyRound className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="password"
                      required
                      value={manageToken}
                      onChange={(e) => setManageToken(e.target.value)}
                      placeholder="agm_..."
                      className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-8 pr-3 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  活动详情说明（8–160 字）<span className="text-rose-500">*</span>
                </span>
                <textarea
                  rows={3}
                  required
                  maxLength={160}
                  value={noticeSummary}
                  onChange={(e) => setNoticeSummary(e.target.value)}
                  placeholder="写明适用分组、具体型号、截止日期与规则限制（禁止密钥与绝对化夸大词）"
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </label>

              {noticeErr && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{noticeErr}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={noticeBusy}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-blue-700 disabled:opacity-60"
              >
                {noticeBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Megaphone className="h-3.5 w-3.5" />}
                校验并提交活动审核
              </button>

              {noticeResult && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs dark:border-emerald-900/60 dark:bg-emerald-950/30">
                  <div className="flex items-center gap-2 font-bold text-emerald-800 dark:text-emerald-300">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>活动已通过机检并进入待审队列（编号：{noticeResult.id}）</span>
                  </div>
                </div>
              )}
            </form>
          )}

          {tab === "registry" && (
            <div className="space-y-5">
              <div>
                <h3 className="text-xs font-bold text-slate-900 dark:text-white">
                  已通过域名所有权核验的认领站点（{verifiedList.length} 家）
                </h3>
                {verifiedList.length === 0 ? (
                  <p className="mt-2 rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    暂无已认领站长；完成「① 域名所有权认领」实时机检后将自动公示在此列表中。
                  </p>
                ) : (
                  <div className="mt-2 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-2 font-semibold">站点</th>
                          <th className="px-3 py-2 font-semibold">核验方式</th>
                          <th className="px-3 py-2 font-semibold">核验时间</th>
                          <th className="px-3 py-2 font-semibold">签署契约</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {verifiedList.map((m) => (
                          <tr key={m.domain}>
                            <td className="px-3 py-2 font-semibold text-slate-900 dark:text-white">
                              {m.brand_name}{" "}
                              <span className="font-mono text-[11px] font-normal text-slate-400">({m.domain})</span>
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px]">{m.method || "—"}</td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                              {(m.verified_at || "").slice(0, 10) || "—"}
                            </td>
                            <td className="px-3 py-2 text-[11px] text-emerald-700 dark:text-emerald-400">
                              反掉包承诺{m.sla?.open_readonly_pricing ? " / 只读报价" : ""}
                              {m.sla?.probe_key_submitted ? " / 供Key实测" : ""}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-rose-200/80 bg-rose-50/50 p-4 dark:border-rose-900/50 dark:bg-rose-950/25">
                <div className="flex items-center gap-2 text-xs font-bold text-rose-800 dark:text-rose-300">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>风控熔断 / 停权公示（{suspendedList.length} 家）</span>
                </div>
                <p className="mt-1 text-[11.5px] text-rose-700/80 dark:text-rose-300/80">
                  以下站点曾因实测掉包/造假或风控异常被禁止自助认领及发布活动：
                </p>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {suspendedList.map((dom) => (
                    <span
                      key={dom}
                      className="rounded-md border border-rose-200 bg-white px-2 py-0.5 font-mono text-[11px] text-rose-700 dark:border-rose-900/60 dark:bg-slate-950 dark:text-rose-300"
                    >
                      {dom}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
