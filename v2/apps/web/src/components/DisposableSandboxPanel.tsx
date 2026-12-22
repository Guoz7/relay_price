import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  Lock,
  ShieldCheck,
  Square,
  Undo2,
  XCircle,
  Zap,
} from "lucide-react";
import { fmtSecZh } from "@relay/shared";
import { appStore, useAppStore } from "../lib/store";
import {
  copyCanvasToClipboard,
  downloadCanvasPng,
  renderVerifyResultShareCard,
} from "../lib/shareCardCanvas";

type SandboxCheckId = "ttft" | "tool" | "cache" | "iq";

interface ContributionPreview {
  scopeKind: "quick_probe" | "deep_probe";
  domain: string;
  groupName: string;
  rawModel: string;
  protocol: "openai" | "anthropic" | "gemini" | "other";
  ok: boolean;
  httpStatus: number | null;
  elapsedMs: number | null;
  ttftMs: number | null;
  toolOk: boolean | null;
  cacheHit: boolean | null;
  failureCode: string;
  observedAt: string;
  expiresAt: string;
}

interface QuickSandboxResult {
  ok: boolean;
  httpStatus: number;
  elapsedMs: number;
  requestedModel?: string;
  returnedModel?: string | null;
  replyPreview?: string;
  errorCode?: string;
  error?: string;
  checkedAt: string;
  disposable?: boolean;
  contributionReceipt?: string;
  contributionPreview?: ContributionPreview;
}

interface DeepSandboxCheckItem {
  status: "pass" | "warn" | "fail" | "skipped";
  elapsedMs: number;
  httpStatus?: number;
  failureCode?: string;
  detail: string;
  ttftMs?: number | null;
  tps?: number | null;
  returnedModel?: string | null;
  toolCalled?: boolean;
  toolName?: string | null;
  cacheReadTokens?: number | null;
  promptTokens?: number | null;
}

interface DeepSandboxResult {
  ok: boolean;
  checkedAt: string;
  model: string;
  protocol: "openai" | "anthropic";
  summary: {
    passed: number;
    warned: number;
    failed: number;
    total: number;
    verdict: "excellent" | "partial" | "failed";
  };
  checks: Partial<Record<SandboxCheckId, DeepSandboxCheckItem>>;
  disposable?: boolean;
  contributionReceipt?: string;
  contributionPreview?: ContributionPreview;
  error?: string;
}

const MODEL_PRESETS = [
  "claude-sonnet-5-5",
  "gpt-5.4",
  "deepseek-v4.1-flash",
  "gpt-4o-mini",
] as const;

const DEEP_CHECKS: ReadonlyArray<{
  id: SandboxCheckId;
  label: string;
  requests: number;
  note: string;
}> = [
  { id: "ttft", label: "流式首字耗时", requests: 1, note: "测流式首字延迟与输出速率" },
  { id: "tool", label: "工具调用透传", requests: 1, note: "检查是否按要求触发函数调用" },
  { id: "cache", label: "缓存读取命中", requests: 2, note: "连续 2 次请求检查缓存字段" },
  { id: "iq", label: "算术与格式检查", requests: 1, note: "单题算术与纯 JSON 格式校验" },
];

const CONSENT_VERSION = "community_byok_v1";

function sanitizeCheckDetail(id: SandboxCheckId, detail: string): string {
  if (id === "iq") {
    return detail.replace(/防降智/g, "算术与格式");
  }
  return detail;
}

/**
 * Isolated Disposable `/verify` Sandbox Panel:
 * - Self-contained React state only; never persists keys to vault, browser disk storage, or cloud sync.
 * - Immediately clears `apiKey` on completion, cancel, account switch, and unmount.
 * - Single quick check by default; zero automatic retries.
 * - Explicit post-test opt-in contribution via short-lived signed receipt, plus one-click revoke.
 */
export function DisposableSandboxPanel() {
  const { authUser, authToken } = useAppStore();
  const accountKey = `${authUser?.username ?? ""}|${authToken ?? ""}`;

  const [baseUrl, setBaseUrl] = useState("https://");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("claude-sonnet-5-5");
  const [protocol, setProtocol] = useState<"openai" | "anthropic">("openai");
  const [groupName, setGroupName] = useState("");

  // Default to single quick check (1 request); extra checks are opt-in and explicitly show request count.
  const [enableDeep, setEnableDeep] = useState(false);
  const [selectedChecks, setSelectedChecks] = useState<SandboxCheckId[]>(["ttft", "tool", "cache", "iq"]);

  const [running, setRunning] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [keyClearedNotice, setKeyClearedNotice] = useState(false);

  const [quickResult, setQuickResult] = useState<QuickSandboxResult | null>(null);
  const [deepResult, setDeepResult] = useState<DeepSandboxResult | null>(null);

  const [receiptToken, setReceiptToken] = useState<string | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<ContributionPreview | null>(null);
  const [contribBusy, setContribBusy] = useState(false);
  const [contribError, setContribError] = useState<string | null>(null);
  const [measurementId, setMeasurementId] = useState<string | null>(null);
  const [revoked, setRevoked] = useState(false);
  const [cardStatus, setCardStatus] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const buildVerifyCardCanvas = () => {
    let hostLabel = "已测试站点";
    try {
      const h = new URL(baseUrl.trim()).hostname.toLowerCase();
      if (h) hostLabel = h;
    } catch {
      // keep fallback
    }
    if (deepResult) {
      return renderVerifyResultShareCard({
        siteLabel: hostLabel,
        model: deepResult.model,
        protocol: deepResult.protocol,
        ok: deepResult.ok,
        httpStatus: deepResult.checks.ttft?.httpStatus ?? deepResult.checks.tool?.httpStatus ?? null,
        elapsedMs: deepResult.checks.ttft?.elapsedMs ?? null,
        ttftMs: deepResult.checks.ttft?.ttftMs ?? null,
        toolOk: deepResult.checks.tool ? deepResult.checks.tool.status === "pass" : null,
        cacheHit: deepResult.checks.cache ? deepResult.checks.cache.status === "pass" : null,
        checkedAt: deepResult.checkedAt,
      });
    }
    if (quickResult) {
      return renderVerifyResultShareCard({
        siteLabel: hostLabel,
        model: quickResult.requestedModel || model,
        protocol,
        ok: quickResult.ok,
        httpStatus: quickResult.httpStatus ?? null,
        elapsedMs: quickResult.elapsedMs ?? null,
        checkedAt: quickResult.checkedAt,
      });
    }
    return null;
  };

  const handleCopyVerifyCard = async () => {
    setCardStatus(null);
    const canvas = buildVerifyCardCanvas();
    if (!canvas) return;
    const res = await copyCanvasToClipboard(canvas);
    if (res.ok) {
      setCardStatus({ tone: "ok", text: "脱敏验真卡已复制到剪贴板" });
    } else {
      setCardStatus({ tone: "err", text: `${res.reason}，请点“下载 PNG”` });
    }
  };

  const handleDownloadVerifyCard = () => {
    setCardStatus(null);
    const canvas = buildVerifyCardCanvas();
    if (!canvas) return;
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCanvasPng(canvas, `relay-verify-${stamp}.png`);
    setCardStatus({ tone: "ok", text: "已下载脱敏验真卡 PNG" });
  };

  const abortRef = useRef<AbortController | null>(null);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const runSeqRef = useRef(0);

  const wipeApiKeyNow = () => {
    setApiKey("");
    if (apiKeyInputRef.current) {
      apiKeyInputRef.current.value = "";
    }
  };

  // Unmount cleanup: abort any in-flight request and scrub transient key / receipt references.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      if (apiKeyInputRef.current) {
        apiKeyInputRef.current.value = "";
      }
    };
  }, []);

  // Account switch cleanup: abort in-flight request, wipe key, and clear previous user's receipt/result.
  const prevAccountRef = useRef(accountKey);
  useEffect(() => {
    if (prevAccountRef.current === accountKey) return;
    prevAccountRef.current = accountKey;
    runSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    wipeApiKeyNow();
    setFormError(null);
    setKeyClearedNotice(false);
    setQuickResult(null);
    setDeepResult(null);
    setReceiptToken(null);
    setReceiptPreview(null);
    setContribError(null);
    setMeasurementId(null);
    setRevoked(false);
  }, [accountKey]);

  const deepRequestCount = selectedChecks.reduce((sum, id) => {
    const meta = DEEP_CHECKS.find((item) => item.id === id);
    return sum + (meta?.requests ?? 1);
  }, 0);

  const toggleCheck = (id: SandboxCheckId) => {
    setSelectedChecks((prev) => {
      if (prev.includes(id)) {
        return prev.length <= 1 ? prev : prev.filter((item) => item !== id);
      }
      return DEEP_CHECKS.map((d) => d.id).filter((item) => item === id || prev.includes(item));
    });
  };

  const handleCancel = () => {
    runSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    wipeApiKeyNow();
    setKeyClearedNotice(true);
    setFormError("已取消本次请求，输入的 Key 已立即清空。");
  };

  const buildHeaders = () => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-RP-Client": "web-v2",
    };
    if (authToken) {
      headers["X-RP-Auth"] = authToken;
    }
    return headers;
  };

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (running) return;

    const cleanUrl = baseUrl.trim();
    const transientKey = apiKey.trim();
    const cleanModel = model.trim();
    const cleanGroup = groupName.trim();

    if (!cleanUrl || !transientKey || !cleanModel) {
      setFormError("请填写接口地址、一次性 API Key 和模型名称。");
      return;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(cleanUrl);
    } catch {
      setFormError("接口地址格式不正确，请填写完整 https:// 地址。");
      return;
    }
    if (parsedUrl.protocol !== "https:") {
      setFormError("一次性验真模式仅允许 https:// 接口地址，不支持明文 http://。");
      return;
    }

    if (enableDeep && selectedChecks.length === 0) {
      setFormError("请至少保留 1 项深测内容。");
      return;
    }

    const seq = ++runSeqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setRunning(true);
    setFormError(null);
    setKeyClearedNotice(false);
    setQuickResult(null);
    setDeepResult(null);
    setReceiptToken(null);
    setReceiptPreview(null);
    setContribError(null);
    setMeasurementId(null);
    setRevoked(false);

    const endpoint = enableDeep ? "/api/v1/verify/deep-check" : "/api/v1/verify";
    const body = enableDeep
      ? {
          baseUrl: cleanUrl,
          apiKey: transientKey,
          model: cleanModel,
          protocol,
          checks: selectedChecks,
          disposable: true,
          ...(cleanGroup ? { groupName: cleanGroup } : {}),
        }
      : {
          baseUrl: cleanUrl,
          apiKey: transientKey,
          model: cleanModel,
          protocol,
          disposable: true,
          ...(cleanGroup ? { groupName: cleanGroup } : {}),
        };

    try {
      // Strictly single-shot request: cache no-store, ZERO automatic retries.
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: buildHeaders(),
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!mountedRef.current || seq !== runSeqRef.current) return;

      if (!res.ok || !data) {
        const msg =
          (data && typeof data.message === "string" && data.message) ||
          (data && typeof data.error === "string" && data.error) ||
          `请求未通过（HTTP ${res.status}）`;
        setFormError(msg);
        return;
      }

      if (enableDeep) {
        const out = data as unknown as DeepSandboxResult;
        setDeepResult(out);
        if (typeof out.contributionReceipt === "string" && out.contributionReceipt) {
          setReceiptToken(out.contributionReceipt);
          setReceiptPreview(out.contributionPreview ?? null);
        }
      } else {
        const out = data as unknown as QuickSandboxResult;
        setQuickResult(out);
        if (typeof out.contributionReceipt === "string" && out.contributionReceipt) {
          setReceiptToken(out.contributionReceipt);
          setReceiptPreview(out.contributionPreview ?? null);
        }
      }
    } catch (err) {
      if (!mountedRef.current || seq !== runSeqRef.current) return;
      if (err instanceof Error && err.name === "AbortError") {
        setFormError("已取消本次请求。");
      } else {
        setFormError("网络连接失败，请确认网络状态后手动重试（本模式不会自动重试）。");
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      // Always wipe apiKey immediately after request completes or fails.
      if (mountedRef.current) {
        wipeApiKeyNow();
        setKeyClearedNotice(true);
        if (seq === runSeqRef.current) {
          setRunning(false);
        }
      }
    }
  };

  const handleContribute = async () => {
    if (!receiptToken || !authToken || contribBusy || measurementId) return;
    setContribBusy(true);
    setContribError(null);
    try {
      const res = await fetch("/api/v1/verify/contribute", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: buildHeaders(),
        body: JSON.stringify({
          receiptToken,
          consentVersion: CONSENT_VERSION,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; measurementId?: string; message?: string; error?: string }
        | null;
      if (!mountedRef.current) return;
      if (!res.ok || !data?.ok || !data.measurementId) {
        setContribError(data?.message || data?.error || `提交失败（HTTP ${res.status}），可重试提交且不会重发模型请求`);
        return;
      }
      setMeasurementId(data.measurementId);
      setRevoked(false);
    } catch {
      if (mountedRef.current) {
        setContribError("网络异常导致提交未完成，可直接重试且不会重发模型请求。");
      }
    } finally {
      if (mountedRef.current) setContribBusy(false);
    }
  };

  const handleRevoke = async () => {
    if (!measurementId || !authToken || contribBusy || revoked) return;
    setContribBusy(true);
    setContribError(null);
    try {
      const res = await fetch("/api/v1/verify/contribute/revoke", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: buildHeaders(),
        body: JSON.stringify({ measurementId }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; error?: string } | null;
      if (!mountedRef.current) return;
      if (!res.ok || !data?.ok) {
        setContribError(data?.message || data?.error || `撤回失败（HTTP ${res.status}）`);
        return;
      }
      setRevoked(true);
    } catch {
      if (mountedRef.current) {
        setContribError("网络异常，撤回请求未送达，请再点一次撤回。");
      }
    } finally {
      if (mountedRef.current) setContribBusy(false);
    }
  };

  const hasResult = Boolean(quickResult || deepResult);

  return (
    <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
      {/* Honest privacy boundary notice */}
      <div className="flex items-start gap-2.5 bg-slate-50/70 px-3.5 py-2.5 text-[12px] leading-relaxed text-slate-600 sm:px-4 dark:bg-slate-950/40 dark:text-slate-300">
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <p className="min-w-0">
          本站后端仅在本次单次请求期间于内存中透传鉴权头，不写库、不存密码本；目标中转站上游会收到本次鉴权头。建议先在目标站建立 ¥0.5–2 限额短期 Key，测完即可吊销。
        </p>
      </div>

      {/* Isolated disposable form */}
      <form onSubmit={handleRun} className="space-y-3.5 px-3.5 py-3.5 sm:px-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="ds-baseurl" className="block text-[11.5px] font-medium text-slate-700 dark:text-slate-300">
              中转站地址（仅支持 HTTPS）
            </label>
            <input
              id="ds-baseurl"
              type="url"
              required
              autoComplete="off"
              spellCheck={false}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.example.com"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-[13px] text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="ds-apikey" className="block text-[11.5px] font-medium text-slate-700 dark:text-slate-300">
              一次性 API Key（测完立即清空）
            </label>
            <input
              ref={apiKeyInputRef}
              id="ds-apikey"
              name="disposable-temp-key"
              type="password"
              required
              autoComplete="off"
              spellCheck={false}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-...（仅内存透传，不落盘）"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-[13px] text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="ds-model" className="block text-[11.5px] font-medium text-slate-700 dark:text-slate-300">
              测试模型
            </label>
            <input
              id="ds-model"
              type="text"
              required
              autoComplete="off"
              spellCheck={false}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="输入精确模型名"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-[12.5px] text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <div className="mt-1.5 flex flex-wrap gap-1">
              {MODEL_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setModel(preset);
                    setProtocol(preset.toLowerCase().includes("claude") ? "anthropic" : "openai");
                  }}
                  className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] transition-colors ${
                    model.trim() === preset
                      ? "bg-blue-600 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="ds-protocol" className="block text-[11.5px] font-medium text-slate-700 dark:text-slate-300">
              接口协议
            </label>
            <select
              id="ds-protocol"
              value={protocol}
              onChange={(e) => setProtocol(e.target.value as "openai" | "anthropic")}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[12.5px] text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="openai">OpenAI 兼容（/v1/chat/completions）</option>
              <option value="anthropic">Anthropic 原生（/v1/messages）</option>
            </select>
          </div>

          <div>
            <label htmlFor="ds-group" className="block text-[11.5px] font-medium text-slate-700 dark:text-slate-300">
              实际分组（选填）
            </label>
            <input
              id="ds-group"
              type="text"
              autoComplete="off"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="不知道请留空，记为未知"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[12.5px] text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
        </div>

        {/* Optional extra checks disclosure — shows exact request count BEFORE user ticks */}
        <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
          <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] font-medium text-slate-800 dark:text-slate-200">
            <input
              type="checkbox"
              checked={enableDeep}
              onChange={(e) => setEnableDeep(e.target.checked)}
              className="h-3.5 w-3.5 accent-blue-600"
            />
            <span>追加单项深测（默认关闭；深测将发送最多 5 次短请求，不自动重试）</span>
          </label>

          {enableDeep && (
            <div className="mt-2.5 space-y-2 pl-5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {DEEP_CHECKS.map((item) => {
                  const checked = selectedChecks.includes(item.id);
                  return (
                    <label
                      key={item.id}
                      className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200/80 px-2.5 py-2 hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/40"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleCheck(item.id)}
                        className="mt-0.5 h-3.5 w-3.5 accent-blue-600"
                      />
                      <span className="min-w-0">
                        <span className="font-medium text-slate-800 dark:text-slate-100">{item.label}</span>
                        <span className="ml-1.5 font-mono text-[10.5px] text-slate-500">{item.requests} 次请求</span>
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">{item.note}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                当前已选 {selectedChecks.length} 项，将向上游发送 <strong className="font-mono text-slate-800 dark:text-slate-200">{deepRequestCount}</strong> 次短请求，不会自动重试。
              </p>
            </div>
          )}
        </div>

        {formError && (
          <div role="alert" className="flex items-center gap-2 text-[12px] text-rose-700 dark:text-rose-300">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
            {enableDeep
              ? `本次共发 ${deepRequestCount} 次请求 · 不写密码本 · 测完清空输入`
              : "默认仅发送 1 次短请求 · 不自动重试 · 测完清空输入"}
          </span>

          <div className="flex items-center gap-2">
            {running && (
              <button
                type="button"
                onClick={handleCancel}
                className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-300"
              >
                <Square className="h-3 w-3 fill-current" />
                取消请求
              </button>
            )}
            <button
              type="submit"
              disabled={running || !baseUrl.trim() || !apiKey.trim() || !model.trim()}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : enableDeep ? (
                <ShieldCheck className="h-3.5 w-3.5" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
              {running
                ? "请求中…"
                : enableDeep
                  ? `发起 ${deepRequestCount} 次深测`
                  : "发送 1 次快测"}
            </button>
          </div>
        </div>
      </form>

      {/* Personal result section */}
      {hasResult && (
        <div className="space-y-3 px-3.5 py-3.5 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-slate-900 dark:text-white">
              本次个人测试结果（仅当前页面可见）
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {keyClearedNotice && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  本次输入的 Key 已自动清空
                </span>
              )}
              <button
                type="button"
                onClick={() => void handleCopyVerifyCard()}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Copy className="h-3 w-3" />
                复制脱敏验真卡
              </button>
              <button
                type="button"
                onClick={handleDownloadVerifyCard}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Download className="h-3 w-3" />
                下载 PNG
              </button>
            </div>
          </div>
          {cardStatus && (
            <p
              className={`text-[11px] font-medium ${
                cardStatus.tone === "ok"
                  ? "text-emerald-700 dark:text-emerald-400"
                  : "text-amber-700 dark:text-amber-400"
              }`}
            >
              {cardStatus.text}
            </p>
          )}

          {quickResult && (
            <div className="space-y-2 border-t border-slate-100 pt-2.5 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 text-[13px] font-semibold ${
                    quickResult.ok
                      ? "text-emerald-700 dark:text-emerald-300"
                      : "text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {quickResult.ok ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                  ) : (
                    <XCircle className="h-4 w-4 shrink-0" />
                  )}
                  {quickResult.ok
                    ? `单次快测返回 HTTP ${quickResult.httpStatus} · 耗时 ${fmtSecZh(quickResult.elapsedMs)}`
                    : quickResult.error || `请求失败（HTTP ${quickResult.httpStatus || 0}）`}
                </span>
                <span className="font-mono text-[11px] text-slate-500 tnum">
                  请求 {quickResult.requestedModel || model} → 返回 {quickResult.returnedModel || "未回传"}
                </span>
              </div>

              {quickResult.replyPreview && (
                <div className="rounded-md bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 break-all dark:bg-slate-950 dark:text-slate-300">
                  {quickResult.replyPreview}
                </div>
              )}
            </div>
          )}

          {deepResult && (
            <div className="space-y-2.5 border-t border-slate-100 pt-2.5 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-slate-900 dark:text-white tnum">
                  已完成 {deepResult.summary.total} 项检查：通过 {deepResult.summary.passed} · 提示 {deepResult.summary.warned} · 失败 {deepResult.summary.failed}
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  {deepResult.model} · {deepResult.protocol.toUpperCase()}
                </span>
              </div>

              <div className="divide-y divide-slate-100 border-y border-slate-100 dark:divide-slate-800 dark:border-slate-800">
                {DEEP_CHECKS.map((meta) => {
                  const item = deepResult.checks[meta.id];
                  if (!item) return null;
                  const statusTone =
                    item.status === "pass"
                      ? "text-emerald-700 dark:text-emerald-300"
                      : item.status === "warn"
                        ? "text-amber-700 dark:text-amber-300"
                        : "text-rose-700 dark:text-rose-300";
                  const statusLabel = item.status === "pass" ? "通过" : item.status === "warn" ? "提示" : "失败";
                  return (
                    <div key={meta.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-slate-800 dark:text-slate-100">{meta.label}</span>
                          <span className="font-mono text-[10.5px] text-slate-400 tnum">
                            {fmtSecZh(item.elapsedMs)}
                            {item.httpStatus ? ` · HTTP ${item.httpStatus}` : ""}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11.5px] text-slate-600 dark:text-slate-300">
                          {sanitizeCheckDetail(meta.id, item.detail)}
                        </p>
                      </div>
                      <span className={`shrink-0 text-[11.5px] font-semibold ${statusTone}`}>{statusLabel}</span>
                    </div>
                  );
                })}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                以上结果仅反映本次单项请求表现，不代表官方真身承诺或长期稳定性背书。
              </p>
            </div>
          )}

          {/* Separate optional post-test opt-in strip */}
          <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
            {authToken && authUser && receiptToken ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                      是否自愿匿名贡献本次脱敏指标？（可选，默认不提交）
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                      拟分享字段：站点、分组、模型、协议、状态码、耗时，不含 Key 与回复内容。
                    </p>
                    {receiptPreview && (
                      <div className="mt-1 font-mono text-[11px] text-slate-600 dark:text-slate-300 tnum">
                        {receiptPreview.domain} · 分组 {receiptPreview.groupName} · {receiptPreview.rawModel} ·{" "}
                        {receiptPreview.protocol.toUpperCase()} · HTTP {receiptPreview.httpStatus ?? 0} ·{" "}
                        {receiptPreview.elapsedMs != null ? `${receiptPreview.elapsedMs}ms` : "—"}
                        {receiptPreview.ttftMs != null ? ` · 首字 ${receiptPreview.ttftMs}ms` : ""}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {!measurementId && (
                      <button
                        type="button"
                        disabled={contribBusy}
                        onClick={() => void handleContribute()}
                        className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                      >
                        {contribBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        仅贡献本次脱敏指标
                      </button>
                    )}

                    {measurementId && !revoked && (
                      <button
                        type="button"
                        disabled={contribBusy}
                        onClick={() => void handleRevoke()}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        {contribBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
                        撤回本次贡献
                      </button>
                    )}
                  </div>
                </div>

                {measurementId && !revoked && (
                  <p className="text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
                    已匿名贡献本次脱敏指标（仅用于社区观察，不影响站点排名或核价）。
                  </p>
                )}

                {revoked && (
                  <p className="text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                    已撤回本次贡献，该记录不再计入社区观察。
                  </p>
                )}

                {contribError && (
                  <p role="alert" className="text-[11.5px] text-rose-700 dark:text-rose-300">
                    {contribError}
                  </p>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-500 dark:text-slate-400">
                <span>登录账号后可选择是否匿名贡献本次脱敏指标（不贡献照样可查看完整结果）</span>
                {!authToken && (
                  <button
                    type="button"
                    onClick={() => appStore.setAuthModalOpen(true)}
                    className="shrink-0 font-semibold text-blue-600 hover:underline dark:text-blue-400"
                  >
                    登录账号
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
