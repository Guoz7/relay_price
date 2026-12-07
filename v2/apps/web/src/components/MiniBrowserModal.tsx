import { useEffect, useState } from "react";
import { Activity, ExternalLink, KeyRound, RefreshCw, ShieldCheck, X } from "lucide-react";
import { fmtSecZh } from "@relay/shared";
import { appStore, useAppStore } from "../lib/store";

export function MiniBrowserModal() {
  const { miniBrowser, monitorLog, vault } = useAppStore();
  const [frameKey, setFrameKey] = useState(0);
  const [loadMs, setLoadMs] = useState<number | null>(null);
  const [startedAt, setStartedAt] = useState<number>(Date.now());
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [noteInput, setNoteInput] = useState("");
  const [savedToast, setSavedToast] = useState(false);

  useEffect(() => {
    if (!miniBrowser) return;
    setStartedAt(Date.now());
    setLoadMs(null);
    const existing = vault.find((v) => v.domain === miniBrowser.domain);
    setApiKeyInput(existing?.apiKey || "");
    setNoteInput(existing?.note || "");
    setSavedToast(false);
  }, [miniBrowser, frameKey]);

  if (!miniBrowser) return null;

  const targetUrl = `https://${miniBrowser.domain}`;
  const siteLogs = monitorLog.filter((m) => m.domain === miniBrowser.domain).slice(0, 8);

  const handleLoad = () => {
    const ms = Math.max(10, Date.now() - startedAt);
    setLoadMs(ms);
    appStore.logMonitor({
      domain: miniBrowser.domain,
      name: miniBrowser.name,
      kind: "browse",
      ok: true,
      ms,
      detail: `站内窗口加载完成 (${fmtSecZh(ms)})`,
    });
  };

  const handlePopout = () => {
    window.open(targetUrl, `rc_win_${miniBrowser.domain}`, "width=1100,height=780,noopener");
    appStore.logMonitor({
      domain: miniBrowser.domain,
      name: miniBrowser.name,
      kind: "browse",
      ok: true,
      ms: loadMs || 0,
      detail: "已以独立小窗打开官网登录",
    });
  };

  const handleSaveVault = () => {
    appStore.upsertVault({
      domain: miniBrowser.domain,
      name: miniBrowser.name,
      baseUrl: targetUrl,
      apiKey: apiKeyInput.trim(),
      note: noteInput.trim(),
    });
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-xs">
      <div className="flex h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        {/* Top Browser Chrome */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 dark:border-slate-800 dark:bg-slate-950">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
            <strong className="truncate text-sm font-bold">{miniBrowser.name}</strong>
            <span className="hidden sm:inline-block rounded-md bg-white px-2.5 py-0.5 font-mono text-xs text-slate-500 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:ring-slate-700">
              {targetUrl}
            </span>
            {loadMs != null && (
              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300 tnum">
                打开耗时 {fmtSecZh(loadMs)}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setFrameKey((k) => k + 1)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <RefreshCw className="h-3.5 w-3.5" /> 刷新
            </button>
            <button
              type="button"
              onClick={handlePopout}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <ExternalLink className="h-3.5 w-3.5" /> 独立小窗
            </button>
            <button
              type="button"
              onClick={() => appStore.openKeyTester(miniBrowser.domain, miniBrowser.name, targetUrl)}
              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
            >
              <ShieldCheck className="h-3.5 w-3.5" /> 测 Key
            </button>
            <button
              type="button"
              onClick={() => appStore.closeMiniBrowser()}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
              aria-label="关闭窗口"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body: Left Live Embedded Browser + Right Monitor & Key Saver */}
        <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-[1fr_320px]">
          <div className="relative flex flex-col bg-white dark:bg-slate-950 min-h-0">
            <div className="border-b border-amber-200/70 bg-amber-50/80 px-4 py-1.5 text-[11.5px] text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300">
              提示：部分站点启用了防嵌套安全头（X-Frame-Options）可能导致下方空白，点右上角「独立小窗」即可直接登录注册并保留监控。
            </div>
            <iframe
              key={frameKey}
              src={targetUrl}
              title={miniBrowser.name}
              onLoad={handleLoad}
              className="h-full w-full flex-1 border-0 bg-white"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            />
          </div>

          <aside className="flex flex-col gap-4 overflow-y-auto border-t border-slate-200 bg-slate-50/80 p-4 lg:border-t-0 lg:border-l dark:border-slate-800 dark:bg-slate-900/90">
            {/* Local Key Vault Quick Save */}
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-950">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
                <KeyRound className="h-3.5 w-3.5 text-blue-600" />
                拿到 Key 后随手存本地实战舱
              </div>
              <p className="mt-1 text-[11px] text-slate-500">仅保存在当前浏览器本地，绝不上传服务器。</p>
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="粘贴 sk-... 令牌"
                className="mt-2 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
              <input
                type="text"
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder="备注（如：充值 ¥20 / 常用分组）"
                className="mt-2 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
              />
              <button
                type="button"
                onClick={handleSaveVault}
                className="mt-2.5 w-full rounded-lg bg-slate-900 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500"
              >
                {savedToast ? "✓ 已存入本地实战舱" : "保存到本地实战舱"}
              </button>
            </div>

            {/* Real-time Monitor Log */}
            <div className="flex-1">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200">
                <Activity className="h-3.5 w-3.5 text-emerald-600" />
                本站监控日志（近 {siteLogs.length} 条）
              </div>
              {siteLogs.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-3 text-xs text-slate-400 dark:border-slate-800">
                  窗口加载、测 Key 结果都会自动记在这里，方便随时回看响应速度。
                </div>
              ) : (
                <ul className="space-y-1.5">
                  {siteLogs.map((ev) => (
                    <li
                      key={ev.id}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11.5px] dark:border-slate-800 dark:bg-slate-950"
                    >
                      <div className="flex items-center justify-between">
                        <span className={`font-semibold ${ev.ok ? "text-emerald-600" : "text-rose-600"}`}>
                          {ev.ok ? "● 正常" : "● 异常"}
                        </span>
                        <span className="font-mono text-[10.5px] text-slate-400">
                          {new Date(ev.ts).toLocaleTimeString("zh-CN", { hour12: false })}
                        </span>
                      </div>
                      <div className="mt-0.5 text-slate-600 dark:text-slate-300">{ev.detail}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
