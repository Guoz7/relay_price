import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Bell,
  BellRing,
  CheckCircle2,
  Crown,
  Loader2,
  RefreshCw,
  Save,
  Send,
  Settings2,
  ShieldAlert,
  Terminal,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import {
  checkVaultAlerts,
  fetchVaultAlertPrefs,
  saveVaultAlertPrefs,
  testVaultAlertWebhook,
  type VaultAlertItem,
  type VaultAlertTestResponse,
} from "../lib/api";
import { MEMBERSHIP_PLAN } from "@relay/shared";
import { appStore, useAppStore } from "../lib/store";

function fmtAlertTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.max(1, Math.round((Date.now() - ts) / 60_000));
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  return `${Math.round(diffHr / 24)} 天前`;
}

export function VaultAlertsPanel() {
  const qc = useQueryClient();
  const { vault, authToken, authUser } = useAppStore();
  const [showPrefs, setShowPrefs] = useState(false);
  const [email, setEmail] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [thresholdPct, setThresholdPct] = useState(10);
  const [enabled, setEnabled] = useState(true);
  const [notifyOutage, setNotifyOutage] = useState(true);
  const [notifyPriceDrop, setNotifyPriceDrop] = useState(true);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const vaultTargets = vault
    .map((v) => ({
      domain: v.domain,
      name: v.name,
    }))
    .filter((v) => Boolean(v.domain));

  const prefsQ = useQuery({
    queryKey: ["vault-alert-prefs", authUser?.username],
    queryFn: fetchVaultAlertPrefs,
    enabled: Boolean(authToken),
    staleTime: 60_000,
  });

  useEffect(() => {
    const p = prefsQ.data?.prefs;
    if (p) {
      setEmail(p.email || authUser?.username || "");
      setWebhookUrl(p.webhookUrl || "");
      setThresholdPct(p.hikeThresholdPct || 10);
      setEnabled(Boolean(p.enabled));
      setNotifyOutage(p.notifyOutage !== false);
      setNotifyPriceDrop(p.notifyPriceDrop !== false);
    }
  }, [prefsQ.data?.prefs, authUser?.username]);

  const checkQ = useQuery({
    queryKey: ["vault-alerts", authUser?.username, vaultTargets.map((t) => t.domain).join(","), thresholdPct],
    queryFn: () => checkVaultAlerts(vaultTargets, thresholdPct),
    enabled: Boolean(authToken),
    staleTime: 60_000,
  });

  const savePrefsMut = useMutation({
    mutationFn: () =>
      saveVaultAlertPrefs({
        enabled,
        email: email.trim(),
        webhookUrl: webhookUrl.trim(),
        hikeThresholdPct: thresholdPct,
        notifyOutage,
        notifyPriceDrop,
        watchedDomains: vaultTargets.map((t) => t.domain),
      }),
    onSuccess: () => {
      setSaveErr(null);
      setSaveMsg("已保存预警规则，监控站列表已同步");
      void qc.invalidateQueries({ queryKey: ["vault-alert-prefs"] });
      void qc.invalidateQueries({ queryKey: ["vault-alerts"] });
      setTimeout(() => setSaveMsg(null), 3500);
    },
    onError: (err: unknown) => {
      setSaveMsg(null);
      setSaveErr(err instanceof Error ? err.message : "保存失败，请检查输入格式");
    },
  });

  const testWebhookMut = useMutation({
    mutationFn: () => testVaultAlertWebhook(webhookUrl.trim() || undefined),
    onMutate: () => {
      setTestResult(null);
    },
    onSuccess: (res: VaultAlertTestResponse) => {
      setTestResult({
        ok: Boolean(res.delivered),
        message: res.message || `已通过 ${res.provider} 送达测试卡片 (HTTP ${res.httpStatus})`,
      });
    },
    onError: (err: unknown) => {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : "测试告警发送失败，请检查 Webhook 地址",
      });
    },
  });

  if (!authToken) {
    return (
      <div className="rounded-2xl border border-indigo-200/80 bg-gradient-to-r from-indigo-50/75 via-white to-blue-50/70 p-4 dark:border-indigo-900/60 dark:from-indigo-950/30 dark:via-slate-900 dark:to-blue-950/25">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <BellRing className="h-4 w-4" />
            </span>
            <div>
              <div className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                Vault 暗中涨价与掉线止损雷达（零知识架构 · Key 永不上传）
              </div>
              <p className="mt-0.5 text-[12px] text-slate-600 dark:text-slate-300">
                登录后自动盯盘你收藏的所有中转站：任一站点暗中涨价 ≥ 10%、在线率骤降或触发风险隔离时立即提醒，避免充了值被悄悄割韭菜。
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => appStore.openConfigGenerator()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Terminal className="h-3.5 w-3.5 text-blue-600" />
              一键配客户端
            </button>
            <button
              type="button"
              onClick={() => appStore.openAuthGate("登录账号立即启用 Vault 暗中涨价与掉线止损雷达", "login")}
              className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-[12px] font-semibold text-white hover:bg-indigo-700"
            >
              登录后启用雷达
            </button>
          </div>
        </div>
      </div>
    );
  }

  const data = checkQ.data;
  const counts = data?.counts ?? { total: 0, priceHikes: 0, outageRisks: 0, priceDrops: 0 };
  const alerts: VaultAlertItem[] = data?.alerts ?? [];
  const isMember = Boolean(data?.isSubscriber || prefsQ.data?.isSubscriber);
  const expAt = prefsQ.data?.subscriptionExpiresAt;

  return (
    <div className="rounded-2xl border border-slate-200/85 bg-white p-4 shadow-xs sm:p-5 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span
            className={`mt-0.5 inline-flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-xl text-white ${
              counts.priceHikes + counts.outageRisks > 0 ? "bg-rose-600" : "bg-emerald-600"
            }`}
          >
            {counts.priceHikes + counts.outageRisks > 0 ? (
              <BellRing className="h-4.5 w-4.5" />
            ) : (
              <Bell className="h-4.5 w-4.5" />
            )}
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[14.5px] font-bold text-slate-900 dark:text-white">
                Vault 暗中涨价 & 掉线止损雷达
              </h2>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                已盯盘 {vaultTargets.length} 家站点
              </span>
              {isMember ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                  <Crown className="h-3 w-3" />
                  会员全量预警{expAt ? ` · 至 ${new Date(expAt).toLocaleDateString()}` : ""}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => appStore.openInquiryModal("subscription", "vault_alerts")}
                  className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                >
                  <Crown className="h-3 w-3" />
                  开通会员（{MEMBERSHIP_PLAN.price}）解锁全量与 Webhook 推送
                </button>
              )}
            </div>
            <p className="mt-0.5 text-[12px] text-slate-500 dark:text-slate-400">
              仅比对站点域名与全网实时价格/心跳快照，您的 API Key 始终留在浏览器本地绝不上传。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => appStore.openConfigGenerator()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1.5 text-[12px] font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
          >
            <Terminal className="h-3.5 w-3.5" />
            一键配客户端
          </button>
          <button
            type="button"
            onClick={() => setShowPrefs((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-semibold transition ${
              showPrefs
                ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            }`}
          >
            <Settings2 className="h-3.5 w-3.5" />
            预警阈值与推送
          </button>
          <button
            type="button"
            disabled={checkQ.isFetching}
            onClick={() => void checkQ.refetch()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkQ.isFetching ? "animate-spin" : ""}`} />
            刷新扫描
          </button>
        </div>
      </div>

      {/* Live Summary Badges */}
      <div className="mt-3.5 grid grid-cols-3 gap-2.5">
        <div className="rounded-xl border border-rose-200/70 bg-rose-50/50 px-3 py-2 dark:border-rose-900/50 dark:bg-rose-950/20">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">
            <TrendingUp className="h-3.5 w-3.5" />
            暗中涨价 (≥{thresholdPct}%)
          </div>
          <div className="mt-0.5 text-[18px] font-bold text-rose-800 tnum dark:text-rose-200">
            {counts.priceHikes}
          </div>
        </div>
        <div className="rounded-xl border border-amber-200/70 bg-amber-50/50 px-3 py-2 dark:border-amber-900/50 dark:bg-amber-950/20">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-amber-800 dark:text-amber-300">
            <ShieldAlert className="h-3.5 w-3.5" />
            掉线 / 风险隔离
          </div>
          <div className="mt-0.5 text-[18px] font-bold text-amber-900 tnum dark:text-amber-200">
            {counts.outageRisks}
          </div>
        </div>
        <div className="rounded-xl border border-emerald-200/70 bg-emerald-50/50 px-3 py-2 dark:border-emerald-900/50 dark:bg-emerald-950/20">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-emerald-700 dark:text-emerald-300">
            <TrendingDown className="h-3.5 w-3.5" />
            降价捡漏
          </div>
          <div className="mt-0.5 text-[18px] font-bold text-emerald-800 tnum dark:text-emerald-200">
            {counts.priceDrops}
          </div>
        </div>
      </div>

      {/* Collapsible Push / Threshold Settings */}
      {showPrefs && (
        <div className="mt-3.5 rounded-xl border border-indigo-200/80 bg-indigo-50/40 p-3.5 dark:border-indigo-900/60 dark:bg-indigo-950/20">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300">
                涨价预警触发阈值（%）
              </label>
              <input
                type="number"
                min={1}
                max={200}
                value={thresholdPct}
                onChange={(e) => setThresholdPct(Math.min(200, Math.max(1, Number(e.target.value) || 10)))}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300">
                接收预警邮箱（预留）
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12.5px] dark:border-slate-700 dark:bg-slate-950"
              />
              <p className="mt-1 text-[10.5px] text-slate-500 dark:text-slate-400">
                预留（当前优先通过飞书/企微/钉钉 Webhook 推送）
              </p>
            </div>
            <div>
              <label className="mb-1 block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300">
                飞书 / 企微 / 钉钉 Webhook（可选）
              </label>
              <input
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://open.feishu.cn/open-apis/bot/..."
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12px] dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-4 text-[12px] text-slate-700 dark:text-slate-300">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="rounded" />
                启用定时巡检推送
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" checked={notifyOutage} onChange={(e) => setNotifyOutage(e.target.checked)} className="rounded" />
                掉线 / 隔离告警
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" checked={notifyPriceDrop} onChange={(e) => setNotifyPriceDrop(e.target.checked)} className="rounded" />
                降价捡漏提醒
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={testWebhookMut.isPending}
                onClick={() => testWebhookMut.mutate()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-60 dark:border-indigo-800 dark:bg-slate-900 dark:text-indigo-300 dark:hover:bg-indigo-950/60"
              >
                {testWebhookMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                发送测试告警
              </button>
              <button
                type="button"
                disabled={savePrefsMut.isPending}
                onClick={() => savePrefsMut.mutate()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-[12px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
              >
                {savePrefsMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                保存预警规则
              </button>
            </div>
          </div>
          {saveMsg && <div className="mt-2 text-[11.5px] font-semibold text-emerald-700 dark:text-emerald-300">{saveMsg}</div>}
          {saveErr && <div className="mt-2 text-[11.5px] font-medium text-rose-600 dark:text-rose-400">{saveErr}</div>}
          {testResult && (
            <div
              className={`mt-2 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium ${
                testResult.ok
                  ? "border-emerald-200 bg-emerald-50/70 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300"
                  : "border-rose-200 bg-rose-50/70 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300"
              }`}
            >
              {testResult.message}
            </div>
          )}
        </div>
      )}

      {/* Triggered Alerts List */}
      <div className="mt-3.5">
        {checkQ.isLoading ? (
          <div className="flex items-center gap-2 py-3 text-[12.5px] text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" /> 正在比对 Vault 站点与最新全网价格快照…
          </div>
        ) : alerts.length > 0 ? (
          <div className="space-y-2">
            {alerts.map((a) => (
              <div
                key={a.id}
                className={`flex flex-col gap-2 rounded-xl border px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between ${
                  a.kind === "price_hike"
                    ? "border-rose-200/85 bg-rose-50/60 dark:border-rose-900/60 dark:bg-rose-950/25"
                    : a.kind === "outage_risk"
                      ? "border-amber-200/85 bg-amber-50/60 dark:border-amber-900/60 dark:bg-amber-950/25"
                      : "border-emerald-200/85 bg-emerald-50/60 dark:border-emerald-900/60 dark:bg-emerald-950/25"
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <AlertTriangle
                      className={`h-3.5 w-3.5 shrink-0 ${
                        a.kind === "price_hike"
                          ? "text-rose-600"
                          : a.kind === "outage_risk"
                            ? "text-amber-600"
                            : "text-emerald-600"
                      }`}
                    />
                    <span className="text-[13px] font-bold text-slate-900 dark:text-white">{a.title}</span>
                    <span className="font-mono text-[11px] text-slate-500">{a.domain}</span>
                    <span className="text-[11px] text-slate-400">{fmtAlertTime(a.occurredAt)}</span>
                  </div>
                  <p className="mt-0.5 text-[12px] text-slate-600 dark:text-slate-300">{a.detail}</p>
                </div>
                {a.kind !== "price_drop" && (
                  <button
                    type="button"
                    onClick={() => appStore.openConfigGenerator({ name: "Agentied API", baseUrl: "https://agentied.top" })}
                    className="shrink-0 rounded-lg bg-slate-900 px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500"
                  >
                    一键切备用配置 →
                  </button>
                )}
              </div>
            ))}

            {(data?.truncatedCount ?? 0) > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 text-[12px] text-indigo-900 dark:border-indigo-900 dark:bg-indigo-950/35 dark:text-indigo-200">
                <span>
                  还有 <strong>{data!.truncatedCount}</strong> 条已触发的涨价/异常预警待查看，开通会员（{MEMBERSHIP_PLAN.price}）即可查看全量并配置 Webhook 推送。
                </span>
                <button
                  type="button"
                  onClick={() => appStore.openInquiryModal("subscription", "vault_alerts_truncated")}
                  className="rounded-lg bg-indigo-600 px-3 py-1 font-semibold text-white hover:bg-indigo-700"
                >
                  开通会员查看全部
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200/75 bg-emerald-50/50 px-3.5 py-2.5 text-[12.5px] text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/20 dark:text-emerald-200">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                {vaultTargets.length > 0
                  ? `你 Vault 内的 ${vaultTargets.length} 家站点近期暂无 ≥${thresholdPct}% 暗中涨价或严重掉线异常。`
                  : "把你正在充值的中转站添加到下方 Vault，雷达会自动为您持续盯盘暗中涨价与掉线风险。"}
              </span>
            </div>
            {(data?.marketSampleHikes?.length ?? 0) > 0 && (
              <div className="rounded-xl border border-slate-200/75 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/50">
                <div className="text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                  全网近期暗中涨价捕获样本（加入 Vault 后若命中你正在用的站将第一时间高亮止损）：
                </div>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {data!.marketSampleHikes.map((h, i) => (
                    <span
                      key={i}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200/70 bg-white px-2.5 py-1 text-[11.5px] text-slate-700 dark:border-rose-900/50 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <TrendingUp className="h-3 w-3 text-rose-500" />
                      <span className="font-semibold">{h.stationName || h.maskedDomain}</span>
                      <span className="text-slate-400">·</span>
                      <span>{h.modelName}</span>
                      {h.pctDelta != null && (
                        <span className="font-mono font-bold text-rose-600">+{Math.round(Math.abs(h.pctDelta))}%</span>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
