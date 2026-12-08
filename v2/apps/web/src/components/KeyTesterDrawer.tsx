import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, ShieldCheck, X, XCircle } from "lucide-react";
import { fmtSecZh } from "@relay/shared";
import { type KeyVerifyResult, verifyApiKey } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

export function KeyTesterDrawer() {
  const { keyTester, vault } = useAppStore();
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("claude-sonnet-5-5");
  const [protocol, setProtocol] = useState<"openai" | "anthropic">("openai");
  const [loading, setLoading] = useState(false);
  const [res, setRes] = useState<KeyVerifyResult | null>(null);

  useEffect(() => {
    if (!keyTester) return;
    const saved = vault.find((v) => v.domain === keyTester.domain);
    setBaseUrl(keyTester.baseUrl || saved?.baseUrl || `https://${keyTester.domain}`);
    setApiKey(saved?.apiKey || "");
    if (saved?.model) setModel(saved.model);
    if (saved?.protocol) setProtocol(saved.protocol);
    setRes(null);
  }, [keyTester]);

  if (!keyTester) return null;

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!baseUrl.trim() || !apiKey.trim()) return;
    setLoading(true);
    setRes(null);
    try {
      const out = await verifyApiKey({ baseUrl: baseUrl.trim(), apiKey: apiKey.trim(), model: model.trim(), protocol });
      setRes(out);
      const snap = {
        ok: out.ok,
        elapsedMs: out.elapsedMs,
        httpStatus: out.httpStatus,
        model: model.trim(),
        returnedModel: out.returnedModel ?? null,
        error: out.error,
        testedAt: out.checkedAt || new Date().toISOString(),
      };
      if (vault.some((v) => v.domain === keyTester.domain)) {
        appStore.updateVaultTest(keyTester.domain, snap);
      } else {
        appStore.upsertVault({
          domain: keyTester.domain,
          name: keyTester.name,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          note: "",
          model: model.trim(),
          protocol,
          lastTest: snap,
        });
      }
      appStore.logMonitor({
        domain: keyTester.domain,
        name: keyTester.name,
        kind: "key_test",
        ok: out.ok,
        ms: out.elapsedMs,
        detail: out.ok
          ? `${model} 通畅 · 耗时 ${fmtSecZh(out.elapsedMs)}`
          : `测试失败 (HTTP ${out.httpStatus || "超时"}): ${out.error || out.replyPreview || ""}`,
      });
    } catch (err) {
      setRes({
        ok: false,
        httpStatus: 0,
        elapsedMs: 0,
        error: err instanceof Error ? err.message : "请求失败",
        checkedAt: new Date().toISOString(),
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-blue-600" />
            <div>
              <h3 className="text-sm font-bold">现场测 Key · {keyTester.name}</h3>
              <p className="text-[11.5px] text-slate-500">仅用于本次发一条极短消息测速，绝不记录你的密钥</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => appStore.closeKeyTester()}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleRun} className="flex flex-1 flex-col gap-3.5 overflow-y-auto p-5">
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">接口地址 (Base URL)</label>
            <input
              type="url"
              required
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">API Key</label>
            <input
              type="password"
              required
              placeholder="sk-..."
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">测试模型</label>
              <input
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">协议格式</label>
              <select
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as "openai" | "anthropic")}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="openai">OpenAI 兼容</option>
                <option value="anthropic">Anthropic 原生</option>
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="mt-1 inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            {loading ? "正在连接测试..." : "立即测速与连通性"}
          </button>

          {res && (
            <div
              className={`mt-2 rounded-xl border p-4 text-xs ${
                res.ok
                  ? "border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/40"
                  : "border-rose-200 bg-rose-50/70 dark:border-rose-900 dark:bg-rose-950/40"
              }`}
            >
              <div className="flex items-center justify-between font-bold">
                <span className={`inline-flex items-center gap-1.5 ${res.ok ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300"}`}>
                  {res.ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                  {res.ok ? "测试通过，可正常对话" : `连接失败 (HTTP ${res.httpStatus || "超时"})`}
                </span>
                <span className="font-mono tnum">{fmtSecZh(res.elapsedMs)}</span>
              </div>
              {res.returnedModel && (
                <div className="mt-2 text-slate-600 dark:text-slate-300">
                  实际返回模型：<code className="font-mono font-semibold">{res.returnedModel}</code>
                </div>
              )}
              <div className="mt-1.5 rounded-lg bg-white/80 p-2 font-mono text-[11px] text-slate-700 break-all dark:bg-slate-950/70 dark:text-slate-300">
                {res.error || res.replyPreview}
              </div>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
