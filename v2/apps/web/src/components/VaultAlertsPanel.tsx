import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Bell,
  BellRing,
  CheckCircle2,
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
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/85 bg-white px-3.5 py-2 shadow-[0_1px_2px_rgba(15,23,42,0.02)] dark:border-slate-800 dark:bg-slate-900">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[12px]">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-indigo-50 text-indigo-600 dark:bg-indigo-950/70 dark:text-indigo-300">
            <BellRing className="h-3.5 w-3.5" />
          </span>
          <span className="whitespace-nowrap font-semibold text-slate-800 dark:text-slate-100">
            Vault 止损雷达
          </span>
          <span className="truncate text-[11.5px] text-slate-500 dark:text-slate-400">
            登录后免费盯盘收藏站点：暗中涨价 ≥10%、掉线骤降或触发风险隔离即时提醒（零知识架构 · Key 永不上传）
          </span>
        </div>
        <button
          type="button"
          onClick={() => appStore.openAuthGate("登录账号立即启用 Vault 暗中涨价与掉线止损雷达", "login")}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-indigo-50 px-2.5 py-1 text-[11.5px] font-semibold text-indigo-700 ring-1 ring-indigo-200/80 transition-colors hover:bg-indigo-600 hover:text-white dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800"
        >
          登录启用雷达
        </button>
      </div>
    );
  }

  const data = checkQ.data;
  const counts = data?.counts ?? { total: 0, priceHikes: 0, outageRisks: 0, priceDrops: 0 };
  const alerts: VaultAlertItem[] = data?.alerts ?? [];
  const hasUrgent = counts.priceHikes + counts.outageRisks > 0;
  const hasDetail = alerts.length > 0 || (data?.marketSampleHikes?.length ?? 0) > 0;

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.02)] dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[12px] tnum">
          <span
            className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-white ${
              hasUrgent ? "bg-rose-600" : "bg-emerald-600"
            }`}
          >
            {hasUrgent ? <BellRing className="h-3.5 w-3.5" /> : <Bell className="h-3.5 w-3.5" />}
          </span>
          <span className="font-semibold text-slate-900 dark:text-white">Vault 止损雷达</span>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            盯盘 {vaultTargets.length} 站
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold ${
              counts.priceHikes > 0
                ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                : "bg-slate-50 text-slate-500 dark:bg-slate-800/70 dark:text-slate-400"
            }`}
          >
            <TrendingUp className="h-3 w-3" /> 涨价(≥{thresholdPct}%) {counts.priceHikes}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold ${
              counts.outageRisks > 0
                ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                : "bg-slate-50 text-slate-500 dark:bg-slate-800/70 dark:text-slate-400"
            }`}
          >
            <ShieldAlert className="h-3 w-3" /> 掉线/隔离 {counts.outageRisks}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold ${
              counts.priceDrops > 0
                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                : "bg-slate-50 text-slate-500 dark:bg-slate-800/70 dark:text-slate-400"
            }`}
          >
            <TrendingDown className="h-3 w-3" /> 降价 {counts.priceDrops}
          </span>
          {!checkQ.isLoading && alerts.length === 0 && vaultTargets.length > 0 && (
            <span className="hidden xl:inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-3 w-3" /> 近期无异常 · Key 仅留本机
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowPrefs((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] font-semibold transition ${
              showPrefs
                ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            }`}
          >
            <Settings2 className="h-3 w-3" />
            阈值与推送
          </button>
          <button
            type="button"
            disabled={checkQ.isFetching}
            onClick={() => void checkQ.refetch()}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11.5px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          >
            <RefreshCw className={`h-3 w-3 ${checkQ.isFetching ? "animate-spin" : ""}`} />
            刷新
          </button>
        </div>
      </div>

      {/* Collapsible Push / Threshold Settings */}
      {showPrefs && (
        <div className="border-t border-slate-100 bg-indigo-50/35 p-3.5 dark:border-slate-800 dark:bg-indigo-950/20">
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

      {/* Triggered Alerts List (only expanded when there are alerts, samples, or prefs open) */}
      {(checkQ.isLoading || hasDetail) && (
      <div className="border-t border-slate-100 px-3.5 py-2.5 dark:border-slate-800">
        {checkQ.isLoading ? (
          <div className="flex items-center gap-2 py-1 text-[12px] text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在比对 Vault 站点与最新全网价格快照…
          </div>
        ) : alerts.length > 0 ? (
          <div className="space-y-1.5">
            {alerts.map((a) => (
              <div
                key={a.id}
                className={`flex flex-col gap-1.5 rounded-lg border px-3 py-2 sm:flex-row sm:items-center sm:justify-between ${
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
                    <span className="text-[12.5px] font-bold text-slate-900 dark:text-white">{a.title}</span>
                    <span className="font-mono text-[11px] text-slate-500">{a.domain}</span>
                    <span className="text-[11px] text-slate-400">{fmtAlertTime(a.occurredAt)}</span>
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-slate-600 dark:text-slate-300">{a.detail}</p>
                </div>
                {a.kind !== "price_drop" && (
                  <button
                    type="button"
                    onClick={() => appStore.openConfigGenerator({ name: "Agentied API", baseUrl: "https://agentied.top" })}
                    className="shrink-0 rounded-md bg-slate-900 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500"
                  >
                    一键切备用配置 →
                  </button>
                )}
              </div>
            ))}

            {(data?.truncatedCount ?? 0) > 0 && (
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-[11.5px] text-indigo-900 dark:border-indigo-900 dark:bg-indigo-950/35 dark:text-indigo-200">
                还有 <strong>{data!.truncatedCount}</strong> 条已触发的预警未在此列出，可调高涨价阈值或缩小 Vault 监控范围后查看。
              </div>
            )}
          </div>
        ) : (data?.marketSampleHikes?.length ?? 0) > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              全网近期涨价预警样本：
            </span>
            {data!.marketSampleHikes.map((h, i) => (
              <span
                key={i}
                className="inline-flex items-center gap-1 rounded-md border border-rose-200/70 bg-rose-50/40 px-2 py-0.5 text-[11px] text-slate-700 dark:border-rose-900/50 dark:bg-rose-950/25 dark:text-slate-200"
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
        ) : null}
      </div>
      )}
    </div>
  );
}
