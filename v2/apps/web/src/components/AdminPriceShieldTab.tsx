import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Inbox,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Sliders,
} from "lucide-react";
import { MEMBERSHIP_PLAN } from "@relay/shared";
import {
  createAdminActivationCodes,
  fetchAdminActivationCodes,
  fetchAdminInquiries,
  fetchAdminPriceShield,
  patchAdminInquiryStatus,
  saveAdminPriceShield,
  type PriceShieldPolicyConfig,
} from "../lib/api";

interface AdminPriceShieldTabProps {
  secret: string;
}

function splitLines(text: string): string[] {
  return text
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function AdminPriceShieldTab({ secret }: AdminPriceShieldTabProps) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<PriceShieldPolicyConfig | null>(null);
  const [whitelistText, setWhitelistText] = useState("");
  const [blacklistText, setBlacklistText] = useState("");
  const [subscribersText, setSubscribersText] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [codeDays, setCodeDays] = useState(30);
  const [codeCount, setCodeCount] = useState(1);
  const [codeNote, setCodeNote] = useState("");
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const shieldQ = useQuery({
    queryKey: ["admin-price-shield", secret],
    queryFn: () => fetchAdminPriceShield(secret),
    enabled: Boolean(secret),
  });

  const inqQ = useQuery({
    queryKey: ["admin-inquiries", secret],
    queryFn: () => fetchAdminInquiries(secret),
    enabled: Boolean(secret),
  });

  const codesQ = useQuery({
    queryKey: ["admin-activation-codes", secret],
    queryFn: () => fetchAdminActivationCodes(secret),
    enabled: Boolean(secret),
  });

  const mintCodesMut = useMutation({
    mutationFn: () => createAdminActivationCodes(secret, { durationDays: codeDays, count: codeCount, note: codeNote }),
    onSuccess: () => {
      setCodeNote("");
      void qc.invalidateQueries({ queryKey: ["admin-activation-codes"] });
    },
  });

  useEffect(() => {
    if (shieldQ.data?.policy && !draft) {
      const p = shieldQ.data.policy;
      setDraft(p);
      setWhitelistText(p.whitelistDomains.join("\n"));
      setBlacklistText(p.blacklistDomains.join("\n"));
      setSubscribersText(p.subscriberUsernames.join("\n"));
    }
  }, [shieldQ.data?.policy, draft]);

  const saveMut = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error("配置未就绪");
      const payload: Partial<PriceShieldPolicyConfig> = {
        ...draft,
        whitelistDomains: splitLines(whitelistText),
        blacklistDomains: splitLines(blacklistText),
        subscriberUsernames: splitLines(subscribersText),
      };
      return saveAdminPriceShield(secret, payload);
    },
    onSuccess: (res) => {
      setDraft(res.policy);
      setWhitelistText(res.policy.whitelistDomains.join("\n"));
      setBlacklistText(res.policy.blacklistDomains.join("\n"));
      setSubscribersText(res.policy.subscriberUsernames.join("\n"));
      setSavedNotice(`已保存并全球实时生效（${new Date(res.policy.updatedAt).toLocaleTimeString()}）`);
      void qc.invalidateQueries({ queryKey: ["admin-price-shield"] });
      void qc.invalidateQueries({ queryKey: ["public-shield-policy"] });
      setTimeout(() => setSavedNotice(null), 4000);
    },
  });

  const statusMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "new" | "contacted" | "closed" }) =>
      patchAdminInquiryStatus(secret, id, status),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin-inquiries"] });
    },
  });

  if (shieldQ.isLoading || !draft) {
    return (
      <div className="flex items-center justify-center py-16 text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        正在加载市场价格保护策略与实时影响统计…
      </div>
    );
  }

  const impact = shieldQ.data?.impact;
  const inquiries = inqQ.data?.items ?? [];

  return (
    <div className="space-y-6">
      {/* Live Impact Readout */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-[15px] font-bold text-slate-900 dark:text-white">
              <ShieldCheck className="h-4.5 w-4.5 text-emerald-600" />
              市场稳定保护实时影响预览
            </h3>
            <p className="mt-0.5 text-[12px] text-slate-500 dark:text-slate-400">
              所有策略持久化在 Cloudflare KV（0 D1 读），保存后全站秒级生效，无需重新部署。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-emerald-50 px-3 py-1 text-[12px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
              全局拦截域名数：{(impact?.globalShieldedCount ?? 0).toLocaleString()} 家
            </span>
            <button
              type="button"
              onClick={() => {
                setDraft(null);
                void shieldQ.refetch();
                void inqQ.refetch();
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[12px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新
            </button>
          </div>
        </div>

        {impact && impact.models.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th className="py-2 pr-3 font-semibold">旗舰模型</th>
                  <th className="py-2 pr-3 font-semibold">市场中位价</th>
                  <th className="py-2 pr-3 font-semibold">基准站 ({draft.benchmarkDomain})</th>
                  <th className="py-2 pr-3 font-semibold">市场地板</th>
                  <th className="py-2 pr-3 font-semibold">基准地板</th>
                  <th className="py-2 pr-3 font-semibold">生效保护线</th>
                  <th className="py-2 font-semibold">屏蔽 / 总计</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {impact.models.map((m) => (
                  <tr key={m.slug}>
                    <td className="py-2 pr-3 font-semibold text-slate-800 dark:text-slate-100">{m.displayName}</td>
                    <td className="py-2 pr-3 font-mono text-slate-600 dark:text-slate-300">
                      {m.medianMonthlyCny != null ? `¥${m.medianMonthlyCny.toFixed(2)}` : "—"}
                    </td>
                    <td className="py-2 pr-3 font-mono text-blue-600 dark:text-blue-400">
                      {m.benchmarkMonthlyCny != null ? `¥${m.benchmarkMonthlyCny.toFixed(2)}` : "未覆盖"}
                    </td>
                    <td className="py-2 pr-3 font-mono text-slate-600 dark:text-slate-300">
                      {m.marketFloorCny > 0 ? `¥${m.marketFloorCny.toFixed(2)}` : "关闭"}
                    </td>
                    <td className="py-2 pr-3 font-mono text-slate-600 dark:text-slate-300">
                      {m.benchmarkFloorCny > 0 ? `¥${m.benchmarkFloorCny.toFixed(2)}` : "—"}
                    </td>
                    <td className="py-2 pr-3 font-mono font-bold text-emerald-700 dark:text-emerald-300">
                      {m.effectiveFloorCny > 0 ? `≥ ¥${m.effectiveFloorCny.toFixed(2)}` : "未拦截"}
                    </td>
                    <td className="py-2 font-mono">
                      <span className="font-bold text-amber-700 dark:text-amber-300">{m.shieldedStations}</span>
                      <span className="text-slate-400"> / {m.totalStations}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Main Policy Editor */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
          <h3 className="flex items-center gap-2 text-[15px] font-bold text-slate-900 dark:text-white">
            <Sliders className="h-4.5 w-4.5 text-blue-600" />
            保护规则与 Agentied 基准线配置
          </h3>
          <div className="flex items-center gap-2.5">
            {savedNotice && (
              <span className="inline-flex items-center gap-1 text-[12px] font-medium text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-4 w-4" />
                {savedNotice}
              </span>
            )}
            <button
              type="button"
              disabled={saveMut.isPending}
              onClick={() => saveMut.mutate()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-60"
            >
              {saveMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              保存并立即生效
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Left: Core thresholds */}
          <div className="space-y-4">
            <label className="flex items-center justify-between rounded-xl border border-slate-200 p-3 dark:border-slate-800">
              <div>
                <div className="text-[13px] font-bold text-slate-900 dark:text-white">启用全站价格保护遮蔽</div>
                <div className="text-[11.5px] text-slate-500">关闭后所有低价站点将按原始比价公开展出</div>
              </div>
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                className="h-4.5 w-4.5 accent-blue-600"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                  展示遮罩方式
                </label>
                <select
                  value={draft.mode}
                  onChange={(e) =>
                    setDraft({ ...draft, mode: e.target.value as PriceShieldPolicyConfig["mode"] })
                  }
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="aggregate">聚合提示 + 彻底隐藏域名（推荐）</option>
                  <option value="masked_rows">匿名占位卡 + 引导开通会员/合作</option>
                  <option value="silent">完全静默过滤（不提示数量）</option>
                </select>
              </div>
              <label className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2 dark:border-slate-800">
                <span className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">提示屏蔽家数</span>
                <input
                  type="checkbox"
                  checked={draft.showShieldedCount}
                  onChange={(e) => setDraft({ ...draft, showShieldedCount: e.target.checked })}
                  className="h-4 w-4 accent-blue-600"
                />
              </label>
            </div>

            {/* Track 1: Market Median Floor */}
            <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                  轨 1 · 市场中位价异常地板
                </span>
                <input
                  type="checkbox"
                  checked={draft.marketFloorEnabled}
                  onChange={(e) => setDraft({ ...draft, marketFloorEnabled: e.target.checked })}
                  className="h-4 w-4 accent-blue-600"
                />
              </div>
              <p className="mt-1 text-[11.5px] text-slate-500">
                屏蔽低于同模型市场中位价 <strong>{Math.round(draft.marketMedianRatio * 100)}%</strong> 的超低价异常站
              </p>
              <div className="mt-2 flex items-center gap-3">
                <input
                  type="range"
                  min={10}
                  max={90}
                  step={5}
                  value={Math.round(draft.marketMedianRatio * 100)}
                  onChange={(e) => setDraft({ ...draft, marketMedianRatio: Number(e.target.value) / 100 })}
                  className="flex-1 accent-blue-600"
                />
                <span className="w-12 text-right font-mono text-[13px] font-bold text-blue-600">
                  {Math.round(draft.marketMedianRatio * 100)}%
                </span>
              </div>
            </div>

            {/* Track 2: Agentied Benchmark Floor */}
            <div className="rounded-xl border border-blue-200/80 bg-blue-50/35 p-3.5 dark:border-blue-900/60 dark:bg-blue-950/20">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                  轨 2 · Agentied 自营基准保护线
                </span>
                <input
                  type="checkbox"
                  checked={draft.benchmarkEnabled}
                  onChange={(e) => setDraft({ ...draft, benchmarkEnabled: e.target.checked })}
                  className="h-4 w-4 accent-blue-600"
                />
              </div>
              <p className="mt-1 text-[11.5px] text-slate-600 dark:text-slate-400">
                自动屏蔽低于基准站同模型报价 <strong>{Math.round(draft.benchmarkRatio * 100)}%</strong> 的其他渠道（白名单站点永不屏蔽）
              </p>
              <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                    基准站域名
                  </label>
                  <input
                    type="text"
                    value={draft.benchmarkDomain}
                    onChange={(e) => setDraft({ ...draft, benchmarkDomain: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                    相对基准比例 ({Math.round(draft.benchmarkRatio * 100)}%)
                  </label>
                  <input
                    type="range"
                    min={50}
                    max={120}
                    step={5}
                    value={Math.round(draft.benchmarkRatio * 100)}
                    onChange={(e) => setDraft({ ...draft, benchmarkRatio: Number(e.target.value) / 100 })}
                    className="mt-1.5 w-full accent-blue-600"
                  />
                </div>
              </div>
            </div>

            {/* Domain Lists */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[12px] font-semibold text-emerald-700 dark:text-emerald-300">
                  永久放行白名单域名（每行一个）
                </label>
                <textarea
                  rows={4}
                  value={whitelistText}
                  onChange={(e) => setWhitelistText(e.target.value)}
                  placeholder="agentied.top&#10;api.odys.work"
                  className="w-full rounded-xl border border-slate-200 bg-white p-2.5 font-mono text-[12px] dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-semibold text-rose-700 dark:text-rose-300">
                  手工屏蔽黑名单域名（每行一个）
                </label>
                <textarea
                  rows={4}
                  value={blacklistText}
                  onChange={(e) => setBlacklistText(e.target.value)}
                  placeholder="sensitive-domain.com&#10;lowprice-leak.net"
                  className="w-full rounded-xl border border-slate-200 bg-white p-2.5 font-mono text-[12px] dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>
          </div>

          {/* Right: Subscription bypass & Business contact */}
          <div className="space-y-4">
            <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/35 p-3.5 dark:border-indigo-900/60 dark:bg-indigo-950/20">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900 dark:text-white">
                  <Crown className="h-4 w-4 text-indigo-600" />
                  会员特权白名单
                </span>
                <input
                  type="checkbox"
                  checked={draft.subscriberBypassEnabled}
                  onChange={(e) => setDraft({ ...draft, subscriberBypassEnabled: e.target.checked })}
                  className="h-4 w-4 accent-indigo-600"
                />
              </div>
              <p className="mt-1 text-[11.5px] text-slate-600 dark:text-slate-400">
                下方列表中的已注册邮箱可在前台一键切换查看完整未遮蔽行情（默认包含管理员 `admin@agentied.work`）。
              </p>
              <textarea
                rows={3}
                value={subscribersText}
                onChange={(e) => setSubscribersText(e.target.value)}
                placeholder="admin@agentied.work&#10;vip@company.com"
                className="mt-2 w-full rounded-xl border border-slate-200 bg-white p-2.5 font-mono text-[12px] dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            <div className="space-y-3 rounded-xl border border-slate-200 p-3.5 dark:border-slate-800">
              <div className="text-[13px] font-bold text-slate-900 dark:text-white">
                对外「稳定市场 / 订阅 / 商务合作」文案与联系方式
              </div>
              <div>
                <label className="mb-1 block text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                  保护条标题
                </label>
                <input
                  type="text"
                  value={draft.businessContact.headline}
                  onChange={(e) =>
                    setDraft({ ...draft, businessContact: { ...draft.businessContact, headline: e.target.value } })
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                  说明正文
                </label>
                <textarea
                  rows={2}
                  value={draft.businessContact.subline}
                  onChange={(e) =>
                    setDraft({ ...draft, businessContact: { ...draft.businessContact, subline: e.target.value } })
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                    企业采购按钮文案
                  </label>
                  <input
                    type="text"
                    value={draft.businessContact.enterpriseLabel || "企业采购 / 对公开票"}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        businessContact: { ...draft.businessContact, enterpriseLabel: e.target.value },
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                    会员按钮文案
                  </label>
                  <input
                    type="text"
                    value={draft.businessContact.subscriptionLabel}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        businessContact: { ...draft.businessContact, subscriptionLabel: e.target.value },
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                    商务邮箱
                  </label>
                  <input
                    type="text"
                    value={draft.businessContact.email}
                    onChange={(e) =>
                      setDraft({ ...draft, businessContact: { ...draft.businessContact, email: e.target.value } })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12px] dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                    QQ 交流/合作群
                  </label>
                  <input
                    type="text"
                    value={draft.businessContact.qqGroup}
                    onChange={(e) =>
                      setDraft({ ...draft, businessContact: { ...draft.businessContact, qqGroup: e.target.value } })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12px] dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                    商务微信号（选填）
                  </label>
                  <input
                    type="text"
                    value={draft.businessContact.wechat}
                    onChange={(e) =>
                      setDraft({ ...draft, businessContact: { ...draft.businessContact, wechat: e.target.value } })
                    }
                    placeholder="填完即刻在前台展示"
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12px] dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                    Telegram（选填）
                  </label>
                  <input
                    type="text"
                    value={draft.businessContact.telegram}
                    onChange={(e) =>
                      setDraft({ ...draft, businessContact: { ...draft.businessContact, telegram: e.target.value } })
                    }
                    placeholder="@your_handle"
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12px] dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* One-Time UUID Membership Activation Code Generator */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-[15px] font-bold text-slate-900 dark:text-white">
              <KeyRound className="h-4.5 w-4.5 text-indigo-600" />
              会员一次性激活码（站内自建 · 零发卡抽成）
            </h3>
            <p className="mt-0.5 text-[12px] text-slate-500 dark:text-slate-400">
              收款核验后一键生成独立 UUID 激活码，用户在会员弹窗自助兑换后自动绑定账号与到期日，单码仅可核销一次。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={codeDays}
              onChange={(e) => setCodeDays(Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] dark:border-slate-700 dark:bg-slate-950"
            >
              <option value={7}>7 天体验</option>
              <option value={30}>30 天体验</option>
              <option value={90}>90 天季卡</option>
              <option value={365}>365 天年卡 ({MEMBERSHIP_PLAN.price})</option>
            </select>
            <select
              value={codeCount}
              onChange={(e) => setCodeCount(Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] dark:border-slate-700 dark:bg-slate-950"
            >
              <option value={1}>生成 1 个</option>
              <option value={5}>生成 5 个</option>
              <option value={10}>生成 10 个</option>
            </select>
            <input
              type="text"
              value={codeNote}
              onChange={(e) => setCodeNote(e.target.value)}
              placeholder="备注（如 微信收款 / 赠体验）"
              className="w-44 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] dark:border-slate-700 dark:bg-slate-950"
            />
            <button
              type="button"
              disabled={mintCodesMut.isPending}
              onClick={() => mintCodesMut.mutate()}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              {mintCodesMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              生成激活码
            </button>
          </div>
        </div>

        {(codesQ.data?.items?.length ?? 0) > 0 && (
          <div className="mt-3 max-h-60 overflow-y-auto divide-y divide-slate-100 rounded-xl border border-slate-100 dark:divide-slate-800 dark:border-slate-800">
            {codesQ.data!.items.map((c) => (
              <div key={c.code} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-slate-100 px-2 py-0.5 font-mono font-bold text-slate-900 dark:bg-slate-800 dark:text-slate-100">
                    {c.code}
                  </code>
                  <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                    {c.durationDays} 天
                  </span>
                  {c.note && <span className="text-slate-500">{c.note}</span>}
                </div>
                <div className="flex items-center gap-2">
                  {c.redeemedBy ? (
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                      已核销 · {c.redeemedBy}
                    </span>
                  ) : (
                    <>
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                        可用
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(c.code);
                          setCopiedCode(c.code);
                          setTimeout(() => setCopiedCode(null), 1500);
                        }}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:border-indigo-300 hover:text-indigo-700 dark:border-slate-700 dark:text-slate-300"
                      >
                        {copiedCode === c.code ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                        {copiedCode === c.code ? "已复制" : "复制"}
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Submitted Inquiries Inbox */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-[15px] font-bold text-slate-900 dark:text-white">
            <Inbox className="h-4.5 w-4.5 text-indigo-600" />
            企业采购 / 订阅开通 / 商务合作收件箱（{inquiries.length}）
          </h3>
        </div>
        {inquiries.length === 0 ? (
          <p className="mt-3 text-[12.5px] text-slate-400">暂无访客提交的企业采购、订阅或商务意向。</p>
        ) : (
          <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
            {inquiries.map((item) => (
              <div key={item.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                        item.kind === "enterprise"
                          ? "bg-purple-100 text-purple-700 dark:bg-purple-900/50 dark:text-purple-200"
                          : item.kind === "subscription"
                            ? "bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300"
                            : item.kind === "whitelist"
                              ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300"
                              : "bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300"
                      }`}
                    >
                      {item.kind === "enterprise"
                        ? "企业采购/开票"
                        : item.kind === "subscription"
                          ? "会员"
                          : item.kind === "whitelist"
                            ? "白名单申请"
                            : "商务合作"}
                    </span>
                    <span className="font-mono text-[12.5px] font-bold text-slate-900 dark:text-white">
                      {item.contact}
                    </span>
                    {item.organization && <span className="text-[12px] text-slate-500">· {item.organization}</span>}
                    {item.budget && (
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                        {item.budget}
                      </span>
                    )}
                    {item.invoiceType && (
                      <span className="rounded bg-purple-50 px-1.5 py-0.5 text-[11px] font-semibold text-purple-700 dark:bg-purple-950/60 dark:text-purple-300">
                        {item.invoiceType}
                      </span>
                    )}
                    {item.domain && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {item.domain}
                      </span>
                    )}
                    <span className="text-[11px] text-slate-400">
                      {new Date(item.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="mt-1 text-[12.5px] text-slate-600 dark:text-slate-300">{item.message}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {(["new", "contacted", "closed"] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      disabled={statusMut.isPending}
                      onClick={() => statusMut.mutate({ id: item.id, status: st })}
                      className={`rounded-lg px-2 py-1 text-[11px] font-semibold transition ${
                        item.status === st
                          ? "bg-slate-900 text-white dark:bg-blue-600"
                          : "border border-slate-200 text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400"
                      }`}
                    >
                      {st === "new" ? "待处理" : st === "contacted" ? "已跟进" : "已归档"}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
