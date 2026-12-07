import { useState } from "react";
import { Activity, CheckCircle2, ExternalLink, KeyRound, Loader2, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { fmtSecZh } from "@relay/shared";
import { type KeyVerifyResult, verifyApiKey } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

export function VerifyVaultPage() {
  const { vault, monitorLog } = useAppStore();
  const [baseUrl, setBaseUrl] = useState("https://");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("claude-sonnet-5-5");
  const [protocol, setProtocol] = useState<"openai" | "anthropic">("openai");
  const [loading, setLoading] = useState(false);
  const [res, setRes] = useState<KeyVerifyResult | null>(null);

  const handleTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!baseUrl.trim() || !apiKey.trim()) return;
    setLoading(true);
    setRes(null);
    try {
      const out = await verifyApiKey({ baseUrl: baseUrl.trim(), apiKey: apiKey.trim(), model: model.trim(), protocol });
      setRes(out);
      let host = baseUrl;
      try {
        host = new URL(baseUrl).hostname;
      } catch {
        // keep raw
      }
      appStore.logMonitor({
        domain: host,
        name: host,
        kind: "key_test",
        ok: out.ok,
        ms: out.elapsedMs,
        detail: out.ok ? `${model} 通过 (${fmtSecZh(out.elapsedMs)})` : `失败 (${out.httpStatus || "超时"})`,
      });
    } catch (err) {
      setRes({
        ok: false,
        httpStatus: 0,
        elapsedMs: 0,
        error: err instanceof Error ? err.message : "测试失败",
        checkedAt: new Date().toISOString(),
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight">一键测 Key 验真与我的本地实战舱</h1>
        <p className="mt-1 text-xs text-slate-500">
          在线发一条极短对话实测任意站点的真实连通性与速度；所有 Key 仅存你自己的浏览器本地，绝不入库。
        </p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Live Key Tester */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <h2 className="flex items-center gap-2 text-base font-bold">
            <ShieldCheck className="h-5 w-5 text-blue-600" /> 现场测速与模型验真
          </h2>
          <form onSubmit={handleTest} className="mt-4 space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">中转站接口地址</label>
              <input
                type="url"
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.example.com"
                className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">API Key</label>
              <input
                type="password"
                required
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-..."
                className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">测试模型</label>
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">协议格式</label>
                <select
                  value={protocol}
                  onChange={(e) => setProtocol(e.target.value as "openai" | "anthropic")}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="openai">OpenAI 兼容</option>
                  <option value="anthropic">Anthropic 原生</option>
                </select>
              </div>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              {loading ? "正在连接实测…" : "开始测速"}
            </button>
          </form>

          {res && (
            <div
              className={`mt-4 rounded-xl border p-4 text-xs ${
                res.ok
                  ? "border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/40"
                  : "border-rose-200 bg-rose-50/70 dark:border-rose-900 dark:bg-rose-950/40"
              }`}
            >
              <div className="flex items-center justify-between font-bold">
                <span className={`inline-flex items-center gap-1.5 ${res.ok ? "text-emerald-700" : "text-rose-700"}`}>
                  {res.ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                  {res.ok ? "测试通过" : `测试失败 (HTTP ${res.httpStatus || "超时"})`}
                </span>
                <span className="font-mono tnum">{fmtSecZh(res.elapsedMs)}</span>
              </div>
              <div className="mt-2 rounded-lg bg-white/80 p-2.5 font-mono text-[11px] break-all dark:bg-slate-950/70">
                {res.error || res.replyPreview}
              </div>
            </div>
          )}
        </section>

        {/* Local Vault & Live Monitor Log */}
        <section className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <h2 className="flex items-center gap-2 text-base font-bold">
              <KeyRound className="h-5 w-5 text-blue-600" /> 本地 Key 实战舱（{vault.length} 家）
            </h2>
            {vault.length === 0 ? (
              <p className="mt-3 rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-400 dark:border-slate-800">
                在比价大厅点任意站点的「开窗」，登录拿到 Key 后即可随手存进本地实战舱并持续记录响应速度。
              </p>
            ) : (
              <ul className="mt-3 space-y-2">
                {vault.map((v) => (
                  <li
                    key={v.domain}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/80 p-3 text-xs dark:border-slate-800 dark:bg-slate-950"
                  >
                    <div className="min-w-0">
                      <div className="font-bold truncate">{v.name}</div>
                      <div className="font-mono text-[11px] text-slate-400 truncate">
                        {v.domain} {v.note ? `· ${v.note}` : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => appStore.openMiniBrowser(v.domain, v.name)}
                        className="rounded-lg bg-blue-50 px-2 py-1 font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBaseUrl(v.baseUrl);
                          setApiKey(v.apiKey);
                        }}
                        className="rounded-lg bg-slate-900 px-2.5 py-1 font-semibold text-white dark:bg-slate-100 dark:text-slate-900"
                      >
                        填入测速
                      </button>
                      <button
                        type="button"
                        onClick={() => appStore.removeVault(v.domain)}
                        className="rounded-lg p-1 text-slate-400 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <h2 className="flex items-center gap-2 text-sm font-bold">
              <Activity className="h-4 w-4 text-emerald-600" /> 站内小窗与实测监控记录（近 {monitorLog.length} 条）
            </h2>
            {monitorLog.length === 0 ? (
              <p className="mt-2 text-xs text-slate-400">暂无记录，使用「开窗」或「测 Key」后会自动沉淀在这里。</p>
            ) : (
              <ul className="mt-2.5 max-h-56 space-y-1.5 overflow-y-auto">
                {monitorLog.slice(0, 15).map((ev) => (
                  <li key={ev.id} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-slate-950">
                    <span className="truncate">
                      <span className={ev.ok ? "text-emerald-600 font-bold" : "text-rose-600 font-bold"}>
                        {ev.ok ? "●" : "✕"}
                      </span>{" "}
                      <strong>{ev.name}</strong> · {ev.detail}
                    </span>
                    <span className="ml-2 shrink-0 font-mono text-[10.5px] text-slate-400">
                      {new Date(ev.ts).toLocaleTimeString("zh-CN", { hour12: false })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
