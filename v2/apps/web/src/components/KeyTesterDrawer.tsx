import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BookmarkPlus, CheckCircle2, Loader2, ShieldCheck, X, XCircle } from "lucide-react";
import { fmtSecZh, type SiteDetailResponse } from "@relay/shared";
import { type KeyVerifyResult, verifyApiKey } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

const MODEL_PRESETS = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "gpt-5.4", label: "GPT-5.4" },
  { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1" },
  { id: "gpt-4o-mini", label: "GPT-4o mini" },
] as const;

export function KeyTesterDrawer() {
  const { keyTester, vault } = useAppStore();
  const qc = useQueryClient();

  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("claude-sonnet-5-5");
  const [protocol, setProtocol] = useState<"openai" | "anthropic">("openai");
  const [saveToVault, setSaveToVault] = useState(false);
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [res, setRes] = useState<KeyVerifyResult | null>(null);

  useEffect(() => {
    if (!keyTester) return;
    const saved = vault.find((v) => v.domain === keyTester.domain);
    const cachedDetail = qc.getQueryData<SiteDetailResponse>(["site-detail", keyTester.domain.toLowerCase()]);
    const siteFirstModel = cachedDetail?.ok ? cachedDetail.flagshipQuotes[0]?.canonical : undefined;

    setBaseUrl(keyTester.baseUrl || saved?.baseUrl || `https://${keyTester.domain}`);
    setApiKey(saved?.apiKey || "");
    setModel(saved?.model || siteFirstModel || "claude-sonnet-5-5");
    setProtocol(saved?.protocol || "openai");
    // Strictly default unchecked: never silently save keys without explicit user opt-in
    setSaveToVault(false);
    setSavedConfirmed(false);
    setRes(null);
  }, [keyTester, qc]);

  if (!keyTester) return null;

  const cachedDetail = qc.getQueryData<SiteDetailResponse>(["site-detail", keyTester.domain.toLowerCase()]);
  const siteSuggestedModels = (cachedDetail?.ok ? cachedDetail.flagshipQuotes.map((q) => q.canonical) : []).filter(
    (slug) => slug && !MODEL_PRESETS.some((p) => p.id === slug),
  );

  const persistWorkingKey = (out: KeyVerifyResult) => {
    const cleanModel = model.trim() || "claude-sonnet-5-5";
    const snap = {
      ok: out.ok,
      elapsedMs: out.elapsedMs,
      httpStatus: out.httpStatus,
      model: cleanModel,
      returnedModel: out.returnedModel ?? null,
      error: out.error,
      testedAt: out.checkedAt || new Date().toISOString(),
    };
    const existing = vault.find((v) => v.domain === keyTester.domain);
    appStore.upsertVault({
      domain: keyTester.domain,
      name: keyTester.name,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      note: existing?.note || "",
      model: cleanModel,
      protocol,
      lastTest: snap,
    });
    appStore.logMonitor({
      domain: keyTester.domain,
      name: keyTester.name,
      kind: "key_test",
      ok: out.ok,
      ms: out.elapsedMs,
      detail: `${cleanModel} 通畅 · 耗时 ${fmtSecZh(out.elapsedMs)}`,
    });
    setSavedConfirmed(true);
  };

  const handleSelectModel = (nextModel: string) => {
    setModel(nextModel);
    if (!nextModel.toLowerCase().includes("claude") && protocol === "anthropic") {
      setProtocol("openai");
    }
  };

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!baseUrl.trim() || !apiKey.trim() || !model.trim()) return;
    setLoading(true);
    setRes(null);
    setSavedConfirmed(false);
    try {
      const out = await verifyApiKey({
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim(),
        model: model.trim(),
        protocol,
      });
      setRes(out);
      // Honesty guarantee: ONLY write to vault when test passed AND user explicitly checked saveToVault
      if (out.ok && saveToVault) {
        persistWorkingKey(out);
      }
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
              <p className="text-[11.5px] text-slate-500">默认仅本次临时测试，绝不私自留存你的密钥</p>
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

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                测试模型（点选常用或手动输入）
              </label>
              <span className="text-[11px] text-slate-400">按该站实际售卖模型选择</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {MODEL_PRESETS.map((preset) => {
                const active = model.trim() === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectModel(preset.id)}
                    className={`rounded-lg px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
                      active
                        ? "bg-blue-600 text-white"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                    }`}
                  >
                    {preset.id}
                  </button>
                );
              })}
              {siteSuggestedModels.slice(0, 2).map((slug) => {
                const active = model.trim() === slug;
                return (
                  <button
                    key={slug}
                    type="button"
                    onClick={() => handleSelectModel(slug)}
                    className={`rounded-lg px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
                      active
                        ? "bg-blue-600 text-white"
                        : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300"
                    }`}
                    title="该站已收录的主力模型"
                  >
                    {slug}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-[11px] font-medium text-slate-500">自定义模型名</label>
                <input
                  type="text"
                  required
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="输入任意模型名..."
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500">协议格式</label>
                <select
                  value={protocol}
                  onChange={(e) => setProtocol(e.target.value as "openai" | "anthropic")}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="openai">OpenAI 兼容（通用）</option>
                  <option value="anthropic">Anthropic 原生（仅 Claude）</option>
                </select>
              </div>
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/50">
            <input
              type="checkbox"
              checked={saveToVault}
              onChange={(e) => setSaveToVault(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            <div className="leading-snug">
              <span className="font-bold text-slate-800 dark:text-slate-100">测通后保存到我的本机密钥本</span>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                默认不勾选（仅临时发一条极短消息测速）；测试失败或未勾选时绝不写入本机存储。
              </p>
            </div>
          </label>

          <button
            type="submit"
            disabled={loading}
            className="mt-0.5 inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            {loading ? "正在连接测试..." : "立即测速与连通性"}
          </button>

          {res && (
            <div
              className={`mt-1 rounded-xl border p-4 text-xs ${
                res.ok
                  ? "border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/40"
                  : "border-rose-200 bg-rose-50/70 dark:border-rose-900 dark:bg-rose-950/40"
              }`}
            >
              <div className="flex items-center justify-between font-bold">
                <span
                  className={`inline-flex items-center gap-1.5 ${
                    res.ok ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300"
                  }`}
                >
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

              {res.ok ? (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-emerald-200/70 pt-2 text-[11px] dark:border-emerald-900/60">
                  {savedConfirmed ? (
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                      ✓ 已按你的勾选保存到本机密钥本
                    </span>
                  ) : (
                    <>
                      <span className="text-slate-500 dark:text-slate-400">本次未留存密钥（纯临时测试）</span>
                      <button
                        type="button"
                        onClick={() => persistWorkingKey(res)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 font-bold text-white hover:bg-emerald-700"
                      >
                        <BookmarkPlus className="h-3 w-3" /> 存入本机密钥本
                      </button>
                    </>
                  )}
                </div>
              ) : (
                <div className="mt-2 text-[11px] text-rose-600/90 dark:text-rose-400">
                  本次测试未成功，系统未保存任何密钥记录。若该站不支持当前模型，请切换上方模型重试。
                </div>
              )}
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
