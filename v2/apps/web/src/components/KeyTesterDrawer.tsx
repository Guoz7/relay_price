import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  BookmarkPlus,
  Brain,
  CheckCircle2,
  Database,
  Gauge,
  Loader2,
  Lock,
  ShieldCheck,
  Wrench,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { fmtSecZh, type SiteDetailResponse } from "@relay/shared";
import {
  deepVerifyApiKey,
  reportSiteTelemetry,
  type DeepVerifyCheckId,
  type DeepVerifyCheckItem,
  type DeepVerifyResponse,
  type KeyVerifyResult,
  verifyApiKey,
} from "../lib/api";
import { appStore, useAppStore } from "../lib/store";

const MODEL_PRESETS = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "gpt-5.4", label: "GPT-5.4" },
  { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1" },
  { id: "gpt-4o-mini", label: "GPT-4o mini" },
] as const;

const ALL_DEEP_CHECKS: readonly DeepVerifyCheckId[] = ["ttft", "tool", "cache", "iq"];

const DEEP_CHECK_META: Record<
  DeepVerifyCheckId,
  {
    title: string;
    shortLabel: string;
    hint: string;
    Icon: typeof Gauge;
  }
> = {
  ttft: {
    title: "流式首字 & 吞吐",
    shortLabel: "TTFT 测速",
    hint: "首字延迟与 tok/s",
    Icon: Gauge,
  },
  tool: {
    title: "Tool Calling 防吞工具",
    shortLabel: "Tool 调用",
    hint: "防静默吞工具",
    Icon: Wrench,
  },
  cache: {
    title: "Prompt Cache 缓存",
    shortLabel: "缓存命中",
    hint: "二次读取命中",
    Icon: Database,
  },
  iq: {
    title: "指令遵循防降智",
    shortLabel: "防降智",
    hint: "算术 + 严格 JSON",
    Icon: Brain,
  },
};

type VerifyMode = "quick" | "deep";

function getStatusStyles(status: DeepVerifyCheckItem["status"]) {
  if (status === "pass") {
    return {
      card: "border-emerald-200 bg-emerald-50/65 dark:border-emerald-900/80 dark:bg-emerald-950/35",
      badge: "bg-emerald-600/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300",
      label: "通过",
      Icon: CheckCircle2,
      iconCls: "text-emerald-600 dark:text-emerald-400",
    };
  }
  if (status === "warn") {
    return {
      card: "border-amber-200 bg-amber-50/70 dark:border-amber-900/80 dark:bg-amber-950/35",
      badge: "bg-amber-500/15 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300",
      label: "预警",
      Icon: AlertTriangle,
      iconCls: "text-amber-600 dark:text-amber-400",
    };
  }
  if (status === "fail") {
    return {
      card: "border-rose-200 bg-rose-50/70 dark:border-rose-900/80 dark:bg-rose-950/35",
      badge: "bg-rose-600/15 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300",
      label: "异常",
      Icon: XCircle,
      iconCls: "text-rose-600 dark:text-rose-400",
    };
  }
  return {
    card: "border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/40",
    badge: "bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400",
    label: "跳过",
    Icon: AlertTriangle,
    iconCls: "text-slate-400",
  };
}

function pickReturnedModelFromDeep(out: DeepVerifyResponse): string | null {
  for (const id of ALL_DEEP_CHECKS) {
    const m = out.checks[id]?.returnedModel;
    if (m) return m;
  }
  return null;
}

export function KeyTesterDrawer() {
  const { keyTester, vault, authToken, authUnlocked } = useAppStore();
  const qc = useQueryClient();

  const [mode, setMode] = useState<VerifyMode>("quick");
  const [selectedChecks, setSelectedChecks] = useState<DeepVerifyCheckId[]>([...ALL_DEEP_CHECKS]);
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("claude-sonnet-5-5");
  const [protocol, setProtocol] = useState<"openai" | "anthropic">("openai");
  const [saveToVault, setSaveToVault] = useState(false);
  const [shareTelemetry, setShareTelemetry] = useState(false);
  const [telemetrySent, setTelemetrySent] = useState(false);
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [res, setRes] = useState<KeyVerifyResult | null>(null);
  const [deepRes, setDeepRes] = useState<DeepVerifyResponse | null>(null);

  useEffect(() => {
    if (!keyTester) return;
    const saved = vault.find((v) => v.domain === keyTester.domain);
    const cachedDetail = qc.getQueryData<SiteDetailResponse>(["site-detail", keyTester.domain.toLowerCase()]);
    const siteFirstModel = cachedDetail?.ok ? cachedDetail.flagshipQuotes[0]?.canonical : undefined;
    const normGroup = (keyTester.group || "").trim().toLowerCase();
    const matchedGroupKey =
      normGroup && Array.isArray(saved?.keys)
        ? saved.keys.find((k) => (k.groupName || "").trim().toLowerCase() === normGroup && k.apiKey?.trim())
        : undefined;
    const targetModel =
      keyTester.rawModel ||
      keyTester.model ||
      matchedGroupKey?.model ||
      saved?.model ||
      siteFirstModel ||
      "claude-sonnet-5-5";
    const inferredProto: "openai" | "anthropic" =
      keyTester.protocol ||
      matchedGroupKey?.protocol ||
      saved?.protocol ||
      (targetModel.toLowerCase().includes("claude") ? "anthropic" : "openai");

    setBaseUrl(keyTester.baseUrl || saved?.baseUrl || `https://${keyTester.domain}`);
    setApiKey(matchedGroupKey?.apiKey || saved?.apiKey || "");
    setModel(targetModel);
    setProtocol(inferredProto);
    // Strictly default unchecked: never silently save keys without explicit user opt-in
    setSaveToVault(false);
    setShareTelemetry(Boolean(authToken));
    setTelemetrySent(false);
    setSavedConfirmed(false);
    setSelectedChecks([...ALL_DEEP_CHECKS]);
    setRes(null);
    setDeepRes(null);
  }, [keyTester, qc, authToken]);

  if (!keyTester) return null;

  const cachedDetail = qc.getQueryData<SiteDetailResponse>(["site-detail", keyTester.domain.toLowerCase()]);
  const siteSuggestedModels = (cachedDetail?.ok ? cachedDetail.flagshipQuotes.map((q) => q.canonical) : []).filter(
    (slug) => slug && !MODEL_PRESETS.some((p) => p.id === slug),
  );

  const toggleCheck = (id: DeepVerifyCheckId) => {
    setSelectedChecks((prev) => {
      if (prev.includes(id)) {
        return prev.length <= 1 ? prev : prev.filter((item) => item !== id);
      }
      return ALL_DEEP_CHECKS.filter((item) => item === id || prev.includes(item));
    });
  };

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
    const existingKeys = Array.isArray(existing?.keys) ? [...existing.keys] : [];
    const cleanKey = apiKey.trim();
    const groupLabel = (keyTester.group || "").trim();
    if (cleanKey && !existingKeys.some((k) => k.apiKey.trim() === cleanKey)) {
      existingKeys.unshift({
        id: `test-${Date.now()}`,
        label: groupLabel ? `${groupLabel} Key` : "已验真 Key",
        apiKey: cleanKey,
        groupName: groupLabel,
        model: cleanModel,
        protocol,
        lastTest: snap,
        createdAt: snap.testedAt || new Date().toISOString(),
      });
    }
    appStore.upsertVault({
      domain: keyTester.domain,
      name: keyTester.name,
      baseUrl: baseUrl.trim(),
      apiKey: cleanKey,
      note: existing?.note || (groupLabel ? `关注分组: ${groupLabel}` : ""),
      model: cleanModel,
      protocol,
      ...(existingKeys.length > 0 ? { keys: existingKeys } : {}),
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

  const persistWorkingDeepKey = (out: DeepVerifyResponse) => {
    const cleanModel = model.trim() || "claude-sonnet-5-5";
    const items = ALL_DEEP_CHECKS.map((id) => out.checks[id]).filter(
      (item): item is DeepVerifyCheckItem => Boolean(item),
    );
    const primaryMs = out.checks.ttft?.ttftMs ?? out.checks.ttft?.elapsedMs ?? items[0]?.elapsedMs ?? 0;
    const firstStatus = items.find((item) => typeof item.httpStatus === "number" && item.httpStatus > 0)?.httpStatus ?? 200;
    const returnedModel = pickReturnedModelFromDeep(out);

    const snap = {
      ok: out.ok,
      elapsedMs: primaryMs,
      httpStatus: firstStatus,
      model: cleanModel,
      returnedModel,
      error: out.error,
      testedAt: out.checkedAt || new Date().toISOString(),
    };
    const existing = vault.find((v) => v.domain === keyTester.domain);
    const existingKeys = Array.isArray(existing?.keys) ? [...existing.keys] : [];
    const cleanKey = apiKey.trim();
    const groupLabel = (keyTester.group || "").trim();
    if (cleanKey && !existingKeys.some((k) => k.apiKey.trim() === cleanKey)) {
      existingKeys.unshift({
        id: `deep-${Date.now()}`,
        label: groupLabel ? `${groupLabel} 验真 Key` : "深度验真 Key",
        apiKey: cleanKey,
        groupName: groupLabel,
        model: cleanModel,
        protocol: out.protocol,
        lastTest: snap,
        createdAt: snap.testedAt || new Date().toISOString(),
      });
    }
    appStore.upsertVault({
      domain: keyTester.domain,
      name: keyTester.name,
      baseUrl: baseUrl.trim(),
      apiKey: cleanKey,
      note: existing?.note || (groupLabel ? `关注分组: ${groupLabel}` : ""),
      model: cleanModel,
      protocol: out.protocol,
      ...(existingKeys.length > 0 ? { keys: existingKeys } : {}),
      lastTest: snap,
    });
    const ttftPart = out.checks.ttft?.ttftMs != null ? ` · TTFT ${out.checks.ttft.ttftMs}ms` : "";
    appStore.logMonitor({
      domain: keyTester.domain,
      name: keyTester.name,
      kind: "key_test",
      ok: out.ok,
      ms: primaryMs,
      detail: `${cleanModel} 深度验真 ${out.summary.passed}/${out.summary.total} 通过${ttftPart}`,
    });
    setSavedConfirmed(true);
  };

  const handleSelectModel = (nextModel: string) => {
    setModel(nextModel);
    if (!nextModel.toLowerCase().includes("claude") && protocol === "anthropic") {
      setProtocol("openai");
    }
  };

  const resolveTelemetryTarget = (): string | null => {
    if (keyTester.siteToken && keyTester.siteToken.startsWith("rp_")) return keyTester.siteToken;
    if (keyTester.domain && (keyTester.domain.startsWith("rp_") || !keyTester.domain.includes("*"))) {
      return keyTester.domain;
    }
    try {
      const h = new URL(baseUrl.trim()).hostname.toLowerCase();
      return h && !h.includes("*") ? h : null;
    } catch {
      return null;
    }
  };

  // Best-effort anonymous telemetry submission (strictly zero API keys / tokens / prompts)
  const submitAnonymousTelemetry = (payload: {
    model: string;
    ok: boolean;
    httpStatus?: number;
    ttftMs?: number | null;
    toolOk?: boolean | null;
    cacheHit?: boolean | null;
  }) => {
    if (!authToken || !shareTelemetry) return;
    const targetDomain = resolveTelemetryTarget();
    if (!targetDomain) return;
    void reportSiteTelemetry({
      domain: targetDomain,
      model: payload.model,
      ok: payload.ok,
      httpStatus: payload.httpStatus,
      ttftMs: payload.ttftMs,
      toolOk: payload.toolOk,
      cacheHit: payload.cacheHit,
    })
      .then((r) => {
        if (r?.ok) {
          setTelemetrySent(true);
          void qc.invalidateQueries({ queryKey: ["site-telemetry"] });
        }
      })
      .catch(() => {
        // Silently ignore telemetry failures; never disrupt key verification UX
      });
  };

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!baseUrl.trim() || !apiKey.trim() || !model.trim()) return;
    if (mode === "deep" && selectedChecks.length === 0) return;

    setLoading(true);
    setRes(null);
    setDeepRes(null);
    setSavedConfirmed(false);
    setTelemetrySent(false);

    if (mode === "deep") {
      try {
        const out = await deepVerifyApiKey({
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
          protocol,
          checks: selectedChecks,
        });
        setDeepRes(out);
        // Honesty guarantee: ONLY write to vault when verification succeeded AND user explicitly checked saveToVault
        if (out.ok && saveToVault) {
          persistWorkingDeepKey(out);
        }
        const deepItems = ALL_DEEP_CHECKS.map((id) => out.checks[id]).filter(
          (item): item is DeepVerifyCheckItem => Boolean(item),
        );
        const deepStatus = deepItems.find((item) => typeof item.httpStatus === "number" && item.httpStatus > 0)?.httpStatus;
        submitAnonymousTelemetry({
          model: model.trim(),
          ok: out.ok,
          httpStatus: deepStatus,
          ttftMs: out.checks.ttft?.ttftMs ?? out.checks.ttft?.elapsedMs ?? null,
          toolOk: out.checks.tool ? out.checks.tool.status === "pass" : null,
          cacheHit: out.checks.cache ? (out.checks.cache.cacheReadTokens ?? 0) > 0 : null,
        });
      } catch (err) {
        setDeepRes({
          ok: false,
          checkedAt: new Date().toISOString(),
          model: model.trim(),
          protocol,
          summary: {
            passed: 0,
            warned: 0,
            failed: selectedChecks.length,
            total: selectedChecks.length,
            verdict: "failed",
          },
          checks: {},
          error: err instanceof Error ? err.message : "深度验真请求失败",
        });
      } finally {
        setLoading(false);
      }
      return;
    }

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
      submitAnonymousTelemetry({
        model: model.trim(),
        ok: out.ok,
        httpStatus: out.httpStatus > 0 ? out.httpStatus : undefined,
        ttftMs: out.elapsedMs > 0 ? out.elapsedMs : null,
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

  const deepReturnedModel = deepRes ? pickReturnedModelFromDeep(deepRes) : null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-lg flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-blue-600" />
            <div>
              <h3 className="flex flex-wrap items-center gap-1.5 text-sm font-bold">
                <span>现场测 Key · {keyTester.name}</span>
                {keyTester.group && (
                  <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                    分组: {keyTester.group}
                  </span>
                )}
              </h3>
              <p className="text-[11.5px] text-slate-500">支持快速连通测速与深度 4 项无日志验真体检</p>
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
          {/* Mode Switcher */}
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => setMode("quick")}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-all ${
                  mode === "quick"
                    ? "bg-white text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                }`}
              >
                <Zap className="h-3.5 w-3.5" />
                快速连通（1s）
              </button>
              <button
                type="button"
                onClick={() => setMode("deep")}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-all ${
                  mode === "deep"
                    ? "bg-white text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                深度 4 项验真
              </button>
            </div>

            {mode === "deep" && (
              <div className="rounded-xl border border-blue-200/80 bg-blue-50/50 p-3 dark:border-blue-900/70 dark:bg-blue-950/30">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11.5px] font-bold text-blue-900 dark:text-blue-200">
                    选择深度体检项目（TTFT / Tool / 缓存 / 防降智）
                  </span>
                  <span className="font-mono text-[11px] text-blue-600 dark:text-blue-300">
                    已选 {selectedChecks.length}/4
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {ALL_DEEP_CHECKS.map((id) => {
                    const meta = DEEP_CHECK_META[id];
                    const checked = selectedChecks.includes(id);
                    const Icon = meta.Icon;
                    return (
                      <label
                        key={id}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11.5px] transition-colors ${
                          checked
                            ? "border-blue-400 bg-white text-slate-900 shadow-2xs dark:border-blue-600 dark:bg-slate-900 dark:text-slate-100"
                            : "border-slate-200 bg-white/50 text-slate-500 hover:bg-white dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-400"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleCheck(id)}
                          className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                        <Icon className={`h-3.5 w-3.5 shrink-0 ${checked ? "text-blue-600 dark:text-blue-400" : "text-slate-400"}`} />
                        <div className="min-w-0 leading-tight">
                          <div className="truncate font-semibold">{meta.shortLabel}</div>
                          <div className="truncate text-[10px] text-slate-500 dark:text-slate-400">{meta.hint}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Zero-log privacy notice */}
            <div className="flex items-start gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/60 px-3 py-2 text-[11px] leading-relaxed text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/35 dark:text-emerald-200">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>通过无日志内存代理绕开浏览器 CORS 限制，API Key 仅用于本次探测，绝不落盘、绝不记录日志。</span>
            </div>
          </div>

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
              <span className="font-bold text-slate-800 dark:text-slate-100">
                {authToken && authUnlocked
                  ? "测通后保存到我的云端加密密码本"
                  : "测通后暂存到本机密钥本（登录后可云同步）"}
              </span>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                默认不勾选（仅本次临时测试）；测试失败或未勾选时绝不写入存储。
              </p>
            </div>
          </label>

          {authToken && (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/50 px-3 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-950/40">
              <input
                type="checkbox"
                checked={shareTelemetry}
                onChange={(e) => setShareTelemetry(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              <div className="leading-snug">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  匿名贡献脱敏耗时到社区实测探活
                </span>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  仅回传站点状态码、TTFT/Tool/缓存结果（严禁且物理拒收任何 API Key 或明文内容）。
                  {telemetrySent && (
                    <span className="ml-1 font-semibold text-emerald-600 dark:text-emerald-400">✓ 本次已贡献</span>
                  )}
                </p>
              </div>
            </label>
          )}

          <button
            type="submit"
            disabled={loading || (mode === "deep" && selectedChecks.length === 0)}
            className="mt-0.5 inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : mode === "deep" ? <ShieldCheck className="h-4 w-4" /> : <Zap className="h-4 w-4" />}
            {loading
              ? mode === "deep"
                ? `正在执行 ${selectedChecks.length} 项深度验真...`
                : "正在连接测试..."
              : mode === "deep"
                ? `启动深度验真（${selectedChecks.length} 项）`
                : "立即测速与连通性"}
          </button>

          {/* Quick check result */}
          {res && (() => {
            const hasValidReply = Boolean(res.ok && res.replyPreview && res.replyPreview.trim().length > 0);
            const isEmpty200 = Boolean(res.ok && !hasValidReply);
            return (
            <div
              className={`mt-1 rounded-xl border p-4 text-xs ${
                hasValidReply
                  ? "border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/40"
                  : isEmpty200
                    ? "border-amber-200 bg-amber-50/70 dark:border-amber-900 dark:bg-amber-950/40"
                    : "border-rose-200 bg-rose-50/70 dark:border-rose-900 dark:bg-rose-950/40"
              }`}
            >
              <div className="flex items-center justify-between font-bold">
                <span
                  className={`inline-flex items-center gap-1.5 ${
                    hasValidReply
                      ? "text-emerald-700 dark:text-emerald-300"
                      : isEmpty200
                        ? "text-amber-700 dark:text-amber-300"
                        : "text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {hasValidReply ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : isEmpty200 ? (
                    <AlertTriangle className="h-4 w-4" />
                  ) : (
                    <XCircle className="h-4 w-4" />
                  )}
                  {hasValidReply
                    ? "有效响应通过，可正常对话"
                    : isEmpty200
                      ? `HTTP ${res.httpStatus || 200} 已连通，但未返回有效正文（建议深度验真）`
                      : `连接失败 (HTTP ${res.httpStatus || "超时"})`}
                </span>
                <span className="font-mono tnum">{fmtSecZh(res.elapsedMs)}</span>
              </div>
              {res.returnedModel && (
                <div className="mt-2 text-slate-600 dark:text-slate-300">
                  实际返回模型：<code className="font-mono font-semibold">{res.returnedModel}</code>
                </div>
              )}
              <div className="mt-1.5 rounded-lg bg-white/80 p-2 font-mono text-[11px] text-slate-700 break-all dark:bg-slate-950/70 dark:text-slate-300">
                {res.error || res.replyPreview || "（服务端返回空内容，请检查模型调用名或更换深度验真核实）"}
              </div>

              {res.ok ? (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-emerald-200/70 pt-2 text-[11px] dark:border-emerald-900/60">
                  {savedConfirmed ? (
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                      ✓ 已{authToken && authUnlocked ? "保存并加密同步" : "暂存到本机密钥本"}
                    </span>
                  ) : (
                    <span className="text-slate-500 dark:text-slate-400">本次未留存密钥（仅临时测试）</span>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!savedConfirmed && (
                      <button
                        type="button"
                        onClick={() => persistWorkingKey(res)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 font-bold text-white hover:bg-emerald-700"
                      >
                        <BookmarkPlus className="h-3 w-3" /> {authToken && authUnlocked ? "存加密密码本" : "暂存本机"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        appStore.openConfigGenerator({
                          name: keyTester.name,
                          baseUrl: baseUrl.trim(),
                          apiKey: apiKey.trim(),
                          model: model.trim(),
                          group: keyTester.group,
                        });
                        appStore.closeKeyTester();
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                    >
                      <Wrench className="h-3 w-3" /> 用此 Key 配客户端 →
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-2 text-[11px] text-rose-600/90 dark:text-rose-400">
                  本次测试未成功，系统未保存任何密钥记录。若该站不支持当前模型，请切换上方模型或分组后重试。
                </div>
              )}
            </div>
            );
          })()}

          {/* Deep 4-check results */}
          {deepRes && (
            <div className="mt-1 space-y-2.5">
              {/* Summary banner */}
              <div
                className={`rounded-xl border p-3.5 text-xs ${
                  deepRes.summary.verdict === "excellent"
                    ? "border-emerald-200 bg-emerald-50/75 dark:border-emerald-900 dark:bg-emerald-950/40"
                    : deepRes.summary.verdict === "partial"
                      ? "border-amber-200 bg-amber-50/75 dark:border-amber-900 dark:bg-amber-950/40"
                      : "border-rose-200 bg-rose-50/75 dark:border-rose-900 dark:bg-rose-950/40"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
                  <span
                    className={`inline-flex items-center gap-1.5 ${
                      deepRes.summary.verdict === "excellent"
                        ? "text-emerald-700 dark:text-emerald-300"
                        : deepRes.summary.verdict === "partial"
                          ? "text-amber-800 dark:text-amber-300"
                          : "text-rose-700 dark:text-rose-300"
                    }`}
                  >
                    {deepRes.summary.verdict === "excellent" ? (
                      <CheckCircle2 className="h-4 w-4" />
                    ) : deepRes.summary.verdict === "partial" ? (
                      <AlertTriangle className="h-4 w-4" />
                    ) : (
                      <XCircle className="h-4 w-4" />
                    )}
                    {deepRes.summary.verdict === "excellent"
                      ? `深度验真全部通过（${deepRes.summary.passed}/${deepRes.summary.total}）`
                      : deepRes.summary.verdict === "partial"
                        ? `部分通过（${deepRes.summary.passed} 通过 · ${deepRes.summary.warned} 预警 · ${deepRes.summary.failed} 异常）`
                        : `深度验真未通过（${deepRes.summary.failed}/${deepRes.summary.total} 失败）`}
                  </span>
                  <span className="rounded-md bg-white/80 px-1.5 py-0.5 font-mono text-[10.5px] uppercase text-slate-600 dark:bg-slate-950/60 dark:text-slate-300">
                    {deepRes.protocol}
                  </span>
                </div>

                {deepReturnedModel && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                    <span>实际返回模型：</span>
                    <code className="rounded bg-white/80 px-1.5 py-0.5 font-mono font-semibold text-slate-800 dark:bg-slate-950/70 dark:text-slate-100">
                      {deepReturnedModel}
                    </code>
                    {deepReturnedModel !== deepRes.model && (
                      <span className="text-[10.5px] text-amber-700 dark:text-amber-300">
                        （请求为 {deepRes.model}）
                      </span>
                    )}
                  </div>
                )}

                {deepRes.error && (
                  <div className="mt-2 rounded-lg bg-white/80 p-2 font-mono text-[11px] text-rose-700 break-all dark:bg-slate-950/70 dark:text-rose-300">
                    {deepRes.error}
                  </div>
                )}
              </div>

              {/* 4 high-density status cards */}
              {Object.keys(deepRes.checks).length > 0 && (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {ALL_DEEP_CHECKS.map((id) => {
                    const item = deepRes.checks[id];
                    if (!item) return null;
                    const meta = DEEP_CHECK_META[id];
                    const st = getStatusStyles(item.status);
                    const CardIcon = meta.Icon;
                    const StatusIcon = st.Icon;

                    return (
                      <div key={id} className={`flex flex-col justify-between rounded-xl border p-3 text-xs ${st.card}`}>
                        <div>
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="inline-flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-100">
                              <CardIcon className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300" />
                              {meta.title}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${st.badge}`}
                            >
                              <StatusIcon className={`h-3 w-3 ${st.iconCls}`} />
                              {st.label}
                            </span>
                          </div>

                          {/* Metric grid per check */}
                          <div className="mt-2 grid grid-cols-2 gap-1.5 rounded-lg bg-white/80 p-2 font-mono text-[11px] tnum dark:bg-slate-950/65">
                            {id === "ttft" && (
                              <>
                                <div>
                                  <div className="text-[10px] font-sans text-slate-500">TTFT 首字</div>
                                  <div className="font-bold text-slate-900 dark:text-slate-100">
                                    {item.ttftMs != null ? `${item.ttftMs} ms` : "—"}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-[10px] font-sans text-slate-500">估算 TPS</div>
                                  <div className="font-bold text-slate-900 dark:text-slate-100">
                                    {item.tps != null ? `${item.tps} tok/s` : "—"}
                                  </div>
                                </div>
                              </>
                            )}

                            {id === "tool" && (
                              <>
                                <div>
                                  <div className="text-[10px] font-sans text-slate-500">Tool Call</div>
                                  <div className="font-bold text-slate-900 dark:text-slate-100">
                                    {item.toolCalled ? `✓ ${item.toolName || "已触发"}` : "未触发"}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-[10px] font-sans text-slate-500">耗时</div>
                                  <div className="font-bold text-slate-900 dark:text-slate-100">
                                    {fmtSecZh(item.elapsedMs)}
                                  </div>
                                </div>
                              </>
                            )}

                            {id === "cache" && (
                              <>
                                <div>
                                  <div className="text-[10px] font-sans text-slate-500">缓存读取</div>
                                  <div className="font-bold text-slate-900 dark:text-slate-100">
                                    {item.cacheReadTokens != null ? `${item.cacheReadTokens.toLocaleString()} tok` : "无字段"}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-[10px] font-sans text-slate-500">输入总计</div>
                                  <div className="font-bold text-slate-900 dark:text-slate-100">
                                    {item.promptTokens != null ? `${item.promptTokens.toLocaleString()} tok` : "—"}
                                  </div>
                                </div>
                              </>
                            )}

                            {id === "iq" && (
                              <>
                                <div>
                                  <div className="text-[10px] font-sans text-slate-500">格式与算术</div>
                                  <div className="font-bold text-slate-900 dark:text-slate-100">
                                    {item.status === "pass" ? "精确命中" : item.status === "warn" ? "格式偏差" : "未通过"}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-[10px] font-sans text-slate-500">耗时</div>
                                  <div className="font-bold text-slate-900 dark:text-slate-100">
                                    {fmtSecZh(item.elapsedMs)}
                                  </div>
                                </div>
                              </>
                            )}
                          </div>

                          <p className="mt-2 text-[11px] leading-relaxed text-slate-700 dark:text-slate-300">
                            {item.detail}
                          </p>
                        </div>

                        <div className="mt-2 flex flex-wrap items-center justify-between gap-1 border-t border-slate-200/70 pt-1.5 font-mono text-[10px] text-slate-500 dark:border-slate-800/80 dark:text-slate-400">
                          <span className="truncate">
                            {item.returnedModel ? `model: ${item.returnedModel}` : `HTTP ${item.httpStatus ?? "—"}`}
                          </span>
                          <span className="shrink-0 tnum">{fmtSecZh(item.elapsedMs)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Vault persistence & client config footer */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-[11px] dark:border-slate-800 dark:bg-slate-950/50">
                {deepRes.ok ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {savedConfirmed ? (
                      <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                        ✓ 已{authToken && authUnlocked ? "保存并加密同步" : "暂存到本机密钥本"}
                      </span>
                    ) : (
                      <span className="text-slate-500 dark:text-slate-400">本次未留存密钥（仅临时深度体检）</span>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {!savedConfirmed && (
                        <button
                          type="button"
                          onClick={() => persistWorkingDeepKey(deepRes)}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 font-bold text-white hover:bg-emerald-700"
                        >
                          <BookmarkPlus className="h-3 w-3" /> {authToken && authUnlocked ? "存加密密码本" : "暂存本机"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          appStore.openConfigGenerator({
                            name: keyTester.name,
                            baseUrl: baseUrl.trim(),
                            apiKey: apiKey.trim(),
                            model: model.trim(),
                            group: keyTester.group,
                          });
                          appStore.closeKeyTester();
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                      >
                        <Wrench className="h-3 w-3" /> 用此 Key 配客户端 →
                      </button>
                    </div>
                  </div>
                ) : (
                  <span className="text-rose-600/90 dark:text-rose-400">
                    本次深度验真未通过，系统未保存任何密钥记录。请检查 API Key、模型名或协议格式后重试。
                  </span>
                )}
              </div>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
