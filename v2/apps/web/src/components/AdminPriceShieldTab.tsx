import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  ArrowRight,
  CheckCircle2,
  Inbox,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  Sliders,
} from "lucide-react";
import {
  fetchAdminInbox,
  fetchAdminPriceShield,
  saveAdminPriceShield,
  type PriceShieldPolicyConfig,
} from "../lib/api";

interface AdminPriceShieldTabProps {
  secret: string;
  notify: (tone: "ok" | "err", text: string) => void;
  onOpenInquiryInbox?: () => void;
}

function LoadError({ label, query }: {
  label: string;
  query: { error: Error | null; isFetching: boolean; refetch: () => Promise<unknown> };
}) {
  return (
    <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
      <span>{label}加载失败：{query.error?.message || "请稍后重试"}</span>
      <button type="button" disabled={query.isFetching} onClick={() => void query.refetch()} className="shrink-0 rounded-lg border px-3 py-1 font-semibold disabled:opacity-50">
        {query.isFetching ? "正在重试…" : "重试"}
      </button>
    </div>
  );
}

function splitLines(text: string): string[] {
  return text
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function AdminPriceShieldTab({ secret, notify, onOpenInquiryInbox }: AdminPriceShieldTabProps) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<PriceShieldPolicyConfig | null>(null);
  const [whitelistText, setWhitelistText] = useState("");
  const [blacklistText, setBlacklistText] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const shieldQ = useQuery({
    queryKey: ["admin-price-shield", secret],
    queryFn: () => fetchAdminPriceShield(secret),
    enabled: Boolean(secret),
  });

  const inboxCountQ = useQuery({
    queryKey: ["admin-inbox-summary", secret],
    queryFn: () => fetchAdminInbox(secret, { limit: 1 }),
    enabled: Boolean(secret),
    staleTime: 20_000,
  });

  useEffect(() => {
    if (shieldQ.data?.policy && !draft) {
      const p = shieldQ.data.policy;
      setDraft(p);
      setWhitelistText(p.whitelistDomains.join("\n"));
      setBlacklistText(p.blacklistDomains.join("\n"));
    }
  }, [shieldQ.data?.policy, draft]);

  const saveMut = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error("配置未就绪");
      const payload: Partial<PriceShieldPolicyConfig> = {
        ...draft,
        whitelistDomains: splitLines(whitelistText),
        blacklistDomains: splitLines(blacklistText),
      };
      return saveAdminPriceShield(secret, payload);
    },
    onSuccess: (res) => {
      setDraft(res.policy);
      setWhitelistText(res.policy.whitelistDomains.join("\n"));
      setBlacklistText(res.policy.blacklistDomains.join("\n"));
      setSavedNotice(`已保存并全球实时生效（${new Date(res.policy.updatedAt).toLocaleTimeString()}）`);
      void qc.invalidateQueries({ queryKey: ["admin-price-shield"] });
      void qc.invalidateQueries({ queryKey: ["public-shield-policy"] });
      setTimeout(() => setSavedNotice(null), 4000);
    },
    onError: (err) => {
      setSavedNotice(null);
      notify("err", `保护策略保存失败：${err.message || "请稍后重试"}`);
    },
  });

  if (shieldQ.isError && !draft) return <LoadError label="市场价格保护策略" query={shieldQ} />;
  if (shieldQ.isLoading || !draft) {
    return (
      <div className="flex items-center justify-center py-16 text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        正在加载市场价格保护策略与实时影响统计…
      </div>
    );
  }

  const impact = shieldQ.data?.impact;
  const pendingInquiryCount = inboxCountQ.data?.counts.pendingInquiry ?? 0;

  return (
    <div className="space-y-6">
      {shieldQ.isError && <LoadError label="市场价格保护策略" query={shieldQ} />}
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
                void inboxCountQ.refetch();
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
                  <th className="py-2 pr-3 font-semibold">市场地板</th>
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
                    <td className="py-2 pr-3 font-mono text-slate-600 dark:text-slate-300">
                      {m.marketFloorCny > 0 ? `¥${m.marketFloorCny.toFixed(2)}` : "关闭"}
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
            保护规则与低价风险观察区配置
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
                  <option value="masked_rows">匿名观察行（展开可见匿名价格区间）</option>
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
                  placeholder="example-site.com&#10;another-site.net"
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

      {/* Unified Intake Inbox Handoff (zero duplicated inquiry management) */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-y border-slate-200 bg-white px-5 py-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Inbox className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h3 className="text-[14px] font-bold text-slate-900 dark:text-white">
              企业咨询与站长工单已统一收纳至「工单收件箱」
            </h3>
            {pendingInquiryCount > 0 && (
              <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 tnum dark:bg-amber-950/60 dark:text-amber-300">
                待处理咨询 {pendingInquiryCount}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            所有企业采购、认证入驻与申诉复核记录统一在同一收件箱处理、留痕与重试提醒。
          </p>
        </div>
        {onOpenInquiryInbox ? (
          <button
            type="button"
            onClick={onOpenInquiryInbox}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            前往统一收件箱 <ArrowRight className="h-3.5 w-3.5" />
          </button>
        ) : (
          <Link
            href="/admin?tab=inbox"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            前往统一收件箱 <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>
    </div>
  );
}
