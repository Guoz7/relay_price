import { useEffect, useRef, useState } from "react";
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
import {
  DRAWER_CARD,
  DRAWER_INK,
  DRAWER_MUTED,
  DRAWER_PRIMARY,
  DRAWER_SCROLL_AREA,
  DRAWER_SECONDARY,
  SideDrawer,
  SideDrawerTabs,
} from "./SideDrawer";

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

type FingerprintStatus = "exact" | "family" | "mismatch" | "missing";

interface FingerprintAssessment {
  status: FingerprintStatus;
  badge: string;
  headline: string;
  detail: string;
  cls: string;
}

function normalizeModelToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[^/]+\//, "")
    .replace(/-\d{8}$|-latest$/g, "")
    .replace(/[\s_]+/g, "-");
}

function extractModelFamily(raw: string): string | null {
  const norm = normalizeModelToken(raw);
  const prefixes = ["claude", "deepseek", "gpt", "o1", "o3", "o4", "gemini", "qwen", "glm", "kimi", "moonshot", "minimax", "grok", "doubao", "llama"];
  for (const p of prefixes) {
    if (norm.startsWith(p)) return p;
  }
  return norm.split("-")[0] || null;
}

function evaluateModelFingerprint(requested: string, returned: string | null | undefined): FingerprintAssessment {
  const reqTrim = (requested || "").trim();
  const retTrim = (returned || "").trim();
  if (!retTrim) {
    return {
      status: "missing",
      badge: "未回传 model 指纹",
      headline: "服务端响应体未返回 model 字段",
      detail: "无法仅凭返回体字段核对真实底层模型，建议结合防降智 IQ / Tool 深度体检结果判断。",
      cls: "border-slate-300 bg-slate-100/80 text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300",
    };
  }
  const reqNorm = normalizeModelToken(reqTrim);
  const retNorm = normalizeModelToken(retTrim);
  if (reqNorm === retNorm || retNorm.startsWith(`${reqNorm}-`) || reqNorm.startsWith(`${retNorm}-`)) {
    return {
      status: "exact",
      badge: "✓ 指纹一致",
      headline: "返回模型指纹与请求型号匹配",
      detail: reqTrim === retTrim ? `请求与响应均为 ${retTrim}` : `版本后缀规范化一致（请求 ${reqTrim} → 返回 ${retTrim}）`,
      cls: "border-emerald-300 bg-emerald-100/80 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-200",
    };
  }
  const reqFam = extractModelFamily(reqTrim);
  const retFam = extractModelFamily(retTrim);
  if (reqFam && retFam && reqFam === retFam) {
    return {
      status: "family",
      badge: "≈ 同系版本差异",
      headline: "返回指纹同属一族但子版本不同",
      detail: `请求 ${reqTrim}，实际返回 ${retTrim}（常见于上游路由到同系日期版或小版本，请核对下方防降智 IQ）`,
      cls: "border-amber-300 bg-amber-100/80 text-amber-800 dark:border-amber-800 dark:bg-amber-950/70 dark:text-amber-200",
    };
  }
  return {
    status: "mismatch",
    badge: "✕ 指纹不符 · 疑似偷换",
    headline: `疑似套壳/偷换模型：请求 ${reqTrim} 却返回 ${retTrim}`,
    detail: "返回模型名与请求不属于同一模型族，存在中转混切廉价模型的高度嫌疑。",
    cls: "border-rose-300 bg-rose-100/85 text-rose-800 dark:border-rose-800 dark:bg-rose-950/75 dark:text-rose-200",
  };
}

export function KeyTesterDrawer() {
  const { keyTester, vault, authToken, authUnlocked } = useAppStore();
  const qc = useQueryClient();

  const [mode, setMode] = useState<VerifyMode>("deep");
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
  const resultRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!res && !deepRes) return;
    const t = setTimeout(() => {
      resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
    return () => clearTimeout(t);
  }, [res, deepRes]);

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

  const runVerification = async (targetMode: VerifyMode) => {
    if (!baseUrl.trim() || !apiKey.trim() || !model.trim()) return;
    if (targetMode === "deep" && selectedChecks.length === 0) return;

    setLoading(true);
    setRes(null);
    setDeepRes(null);
    setSavedConfirmed(false);
    setTelemetrySent(false);

    if (targetMode === "deep") {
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

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    await runVerification(mode);
  };

  const deepReturnedModel = deepRes ? pickReturnedModelFromDeep(deepRes) : null;

  const MODE_TABS = [
    ["deep", "深度验真（真假 / 指纹 / 防降智）"],
    ["quick", "快速连通（1s）"],
  ] as const;

  const activeOk = mode === "deep" ? Boolean(deepRes?.ok) : Boolean(res?.ok);
  const formId = "key-tester-form";

  const formatMetricSummary = (id: DeepVerifyCheckId, item: DeepVerifyCheckItem) => {
    if (id === "ttft") {
      const a = item.ttftMs != null ? `${item.ttftMs}ms` : "—";
      const b = item.tps != null ? `${item.tps} tok/s` : fmtSecZh(item.elapsedMs);
      return `${a} · ${b}`;
    }
    if (id === "tool") {
      return item.toolCalled ? `✓ ${item.toolName || "已触发"}` : "未触发 tool_calls";
    }
    if (id === "cache") {
      const hit = item.cacheReadTokens != null ? `${item.cacheReadTokens.toLocaleString()} tok` : "无字段";
      const total = item.promptTokens != null ? ` / ${item.promptTokens.toLocaleString()}` : "";
      return `${hit}${total}`;
    }
    return item.status === "pass" ? "算术+JSON 命中" : item.status === "warn" ? "格式偏差" : "未通过";
  };

  return (
    <SideDrawer
      title={`现场测 Key · ${keyTester.name}`}
      close={() => appStore.closeKeyTester()}
      maxWidthClass="max-w-[540px]"
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {keyTester.group && (
            <span className="rounded-md bg-blue-50 px-2 py-0.5 font-medium text-blue-700 dark:bg-blue-950 dark:text-blue-300">
              当前分组 · {keyTester.group}
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <Lock className="size-3 text-emerald-600 dark:text-emerald-400" />
            无日志内存代理 · Key 绝不落盘
          </span>
        </span>
      }
      tabs={
        <SideDrawerTabs
          items={MODE_TABS}
          active={mode}
          onChange={setMode}
          ariaLabel="测 Key 模式"
          idPrefix="keytest-tab"
        />
      }
      footer={
        <>
          <div className="flex flex-wrap items-center gap-2">
            {activeOk && !savedConfirmed && (
              <button
                type="button"
                className={DRAWER_SECONDARY}
                onClick={() => {
                  if (mode === "deep" && deepRes) persistWorkingDeepKey(deepRes);
                  else if (res) persistWorkingKey(res);
                }}
              >
                <BookmarkPlus className="size-3.5" />
                {authToken && authUnlocked ? "存加密密码本" : "暂存本机"}
              </button>
            )}
            {activeOk && savedConfirmed && (
              <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                ✓ 已{authToken && authUnlocked ? "加密云同步" : "暂存本机"}
              </span>
            )}
            {activeOk ? (
              <button
                type="button"
                className={DRAWER_SECONDARY}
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
              >
                <Wrench className="size-3.5" />
                配客户端 →
              </button>
            ) : (
              <span className={`text-[11px] ${DRAWER_MUTED}`}>
                {mode === "deep" ? `已选 ${selectedChecks.length}/4 项验真` : "仅验证接口连通与返回指纹"}
              </span>
            )}
          </div>
          <button
            type="submit"
            form={formId}
            disabled={loading || (mode === "deep" && selectedChecks.length === 0)}
            className={DRAWER_PRIMARY}
          >
            {loading ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : mode === "deep" ? (
              <ShieldCheck className="size-3.5" />
            ) : (
              <Zap className="size-3.5" />
            )}
            {loading
              ? mode === "deep"
                ? `验真中 (${selectedChecks.length}项)…`
                : "测速中…"
              : mode === "deep"
                ? `启动深度验真（${selectedChecks.length} 项）`
                : "立即测速"}
          </button>
        </>
      }
    >
      <div className={`${DRAWER_SCROLL_AREA} space-y-4 text-xs`}>
        <form id={formId} onSubmit={handleRun} className={`${DRAWER_CARD} space-y-3 p-3.5`}>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className={`block text-[11px] ${DRAWER_MUTED}`}>接口地址 (Base URL)</label>
              <input
                type="url"
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                className="mt-1 h-8.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs focus:border-blue-400 focus:ring-2 focus:ring-blue-500/15 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className={`block text-[11px] ${DRAWER_MUTED}`}>API Key</label>
              <input
                type="password"
                required
                placeholder="sk-..."
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                className="mt-1 h-8.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs focus:border-blue-400 focus:ring-2 focus:ring-blue-500/15 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className={`text-[11px] ${DRAWER_MUTED}`}>测试模型</span>
              <span className="text-[10.5px] text-slate-400">点选常用或手动填写</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {MODEL_PRESETS.map((preset) => {
                const active = model.trim() === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectModel(preset.id)}
                    className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-medium transition-colors ${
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
                    className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-medium transition-colors ${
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
            <div className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-2">
              <div>
                <label className={`block text-[11px] ${DRAWER_MUTED}`}>自定义模型名</label>
                <input
                  type="text"
                  required
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="输入任意模型名..."
                  className="mt-1 h-8.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs focus:border-blue-400 focus:ring-2 focus:ring-blue-500/15 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className={`block text-[11px] ${DRAWER_MUTED}`}>协议格式</label>
                <select
                  value={protocol}
                  onChange={(e) => setProtocol(e.target.value as "openai" | "anthropic")}
                  className="mt-1 h-8.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs focus:border-blue-400 focus:ring-2 focus:ring-blue-500/15 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="openai">OpenAI 兼容（通用）</option>
                  <option value="anthropic">Anthropic 原生（仅 Claude）</option>
                </select>
              </div>
            </div>
          </div>

          {mode === "deep" && (
            <div className="border-t border-slate-100 pt-2.5 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={`text-[11px] ${DRAWER_MUTED}`}>检验项目 ({selectedChecks.length}/4)</span>
                <div className="flex flex-wrap gap-1.5">
                  {ALL_DEEP_CHECKS.map((id) => {
                    const meta = DEEP_CHECK_META[id];
                    const checked = selectedChecks.includes(id);
                    return (
                      <label
                        key={id}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                          checked
                            ? "border-blue-200 bg-blue-50/70 font-medium text-blue-700 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
                            : "border-slate-200 bg-white text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleCheck(id)}
                          className="size-3 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                        {meta.shortLabel}
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-slate-100 pt-2.5 text-[11px] dark:border-slate-800">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={saveToVault}
                onChange={(e) => setSaveToVault(e.target.checked)}
                className="size-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span>{authToken && authUnlocked ? "测通后同步密码本" : "测通后暂存本机"}</span>
            </label>
            {authToken && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-600 dark:text-slate-400">
                <input
                  type="checkbox"
                  checked={shareTelemetry}
                  onChange={(e) => setShareTelemetry(e.target.checked)}
                  className="size-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>
                  贡献脱敏耗时{telemetrySent && <strong className="ml-1 text-emerald-600 dark:text-emerald-400">✓</strong>}
                </span>
              </label>
            )}
          </div>
        </form>

        <div ref={resultRef} className="scroll-mt-2" />

        {/* Quick check result (unified flat card + dl grammar) */}
        {res && (() => {
          const hasValidReply = Boolean(res.ok && res.replyPreview && res.replyPreview.trim().length > 0);
          const isEmpty200 = Boolean(res.ok && !hasValidReply);
          const fp = evaluateModelFingerprint(model, res.returnedModel);
          const isMismatch = fp.status === "mismatch";
          return (
            <section className={`${DRAWER_CARD} overflow-hidden`}>
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                <span
                  className={`inline-flex items-center gap-1.5 font-semibold ${
                    isMismatch
                      ? "text-rose-700 dark:text-rose-300"
                      : hasValidReply
                        ? "text-emerald-700 dark:text-emerald-300"
                        : isEmpty200
                          ? "text-amber-700 dark:text-amber-300"
                          : "text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {isMismatch ? (
                    <XCircle className="size-4 shrink-0" />
                  ) : hasValidReply ? (
                    <CheckCircle2 className="size-4 shrink-0" />
                  ) : isEmpty200 ? (
                    <AlertTriangle className="size-4 shrink-0" />
                  ) : (
                    <XCircle className="size-4 shrink-0" />
                  )}
                  {isMismatch
                    ? "指纹不一致 · 疑似偷换模型"
                    : hasValidReply
                      ? `接口连通 (${fmtSecZh(res.elapsedMs)}) · 未验防降智`
                      : isEmpty200
                        ? `HTTP ${res.httpStatus || 200} 空回复`
                        : `连接失败 (HTTP ${res.httpStatus || "超时"})`}
                </span>
                <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${fp.cls}`}>
                  {fp.badge}
                </span>
              </div>

              <dl className="grid grid-cols-2 gap-3 border-t border-slate-100 bg-slate-50/70 px-3.5 py-2 font-mono text-[11px] dark:border-slate-800 dark:bg-slate-950/50">
                <div className="min-w-0">
                  <dt className={`font-sans text-[10.5px] ${DRAWER_MUTED}`}>请求模型</dt>
                  <dd className={`mt-0.5 truncate font-semibold ${DRAWER_INK}`}>{model.trim()}</dd>
                </div>
                <div className="min-w-0">
                  <dt className={`font-sans text-[10.5px] ${DRAWER_MUTED}`}>返回指纹</dt>
                  <dd
                    className={`mt-0.5 truncate font-semibold ${
                      isMismatch ? "text-rose-600 dark:text-rose-400" : DRAWER_INK
                    }`}
                  >
                    {res.returnedModel || "未回传 model"}
                  </dd>
                </div>
              </dl>

              <div className="space-y-2 border-t border-slate-100 px-3.5 py-2.5 dark:border-slate-800">
                <p className={`text-[11px] ${DRAWER_MUTED}`}>{fp.detail}</p>
                <div className="rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 break-all dark:bg-slate-950 dark:text-slate-300">
                  {res.error || res.replyPreview || "服务端返回空内容，建议切换「深度验真」核实。"}
                </div>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    setMode("deep");
                    void runVerification("deep");
                  }}
                  className="text-[11.5px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
                >
                  切换到「深度验真」测真伪与防降智 →
                </button>
              </div>
            </section>
          );
        })()}

        {/* Deep 4-check results (unified flat card + hairline table grammar matching MarketPage & SelfApiPage) */}
        {deepRes && (() => {
          const fp = evaluateModelFingerprint(deepRes.model, deepReturnedModel);
          const iqCheck = deepRes.checks.iq;
          const isDanger = fp.status === "mismatch" || iqCheck?.status === "fail" || deepRes.summary.verdict === "failed";
          const isGood = !isDanger && deepRes.summary.verdict === "excellent";
          const truthHeading =
            fp.status === "mismatch"
              ? "疑似套壳 / 偷换模型"
              : iqCheck?.status === "fail"
                ? "疑似严重降智（IQ 未通过）"
                : deepRes.summary.verdict === "excellent"
                  ? `真实满血通过（${deepRes.summary.passed}/${deepRes.summary.total}）`
                  : deepRes.summary.verdict === "partial"
                    ? `部分异常（${deepRes.summary.passed}过 / ${deepRes.summary.warned}警 / ${deepRes.summary.failed}败）`
                    : `验真未通过（${deepRes.summary.failed}/${deepRes.summary.total} 失败）`;
          return (
            <section className={`${DRAWER_CARD} overflow-hidden`}>
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                <span
                  className={`inline-flex items-center gap-1.5 text-[13px] font-semibold ${
                    isGood
                      ? "text-emerald-700 dark:text-emerald-300"
                      : isDanger
                        ? "text-rose-700 dark:text-rose-300"
                        : "text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {isGood ? (
                    <CheckCircle2 className="size-4 shrink-0" />
                  ) : isDanger ? (
                    <XCircle className="size-4 shrink-0" />
                  ) : (
                    <AlertTriangle className="size-4 shrink-0" />
                  )}
                  {truthHeading}
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {deepRes.protocol}
                  </span>
                  <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${fp.cls}`}>
                    {fp.badge}
                  </span>
                </div>
              </div>

              <dl className="grid grid-cols-2 gap-3 border-t border-slate-100 bg-slate-50/70 px-3.5 py-2 font-mono text-[11px] dark:border-slate-800 dark:bg-slate-950/50">
                <div className="min-w-0">
                  <dt className={`font-sans text-[10.5px] ${DRAWER_MUTED}`}>请求模型</dt>
                  <dd className={`mt-0.5 truncate font-semibold ${DRAWER_INK}`}>{deepRes.model}</dd>
                </div>
                <div className="min-w-0">
                  <dt className={`font-sans text-[10.5px] ${DRAWER_MUTED}`}>返回指纹</dt>
                  <dd
                    className={`mt-0.5 truncate font-semibold ${
                      fp.status === "mismatch"
                        ? "text-rose-600 dark:text-rose-400"
                        : fp.status === "exact"
                          ? "text-emerald-700 dark:text-emerald-300"
                          : DRAWER_INK
                    }`}
                  >
                    {deepReturnedModel || "未回传 model 字段"}
                  </dd>
                </div>
              </dl>

              {deepRes.error && (
                <div className="border-t border-slate-100 bg-rose-50/50 px-3.5 py-2 font-mono text-[11px] text-rose-700 break-all dark:border-slate-800 dark:bg-rose-950/30 dark:text-rose-300">
                  {deepRes.error}
                </div>
              )}

              {Object.keys(deepRes.checks).length > 0 && (
                <table className="w-full border-t border-slate-100 text-left text-xs tnum dark:border-slate-800">
                  <thead className={`bg-slate-50/60 text-[10.5px] ${DRAWER_MUTED} dark:bg-slate-950/40`}>
                    <tr>
                      <th className="py-1.5 pr-2 pl-3.5 font-medium">检验项</th>
                      <th className="px-2 py-1.5 font-medium">实测指标</th>
                      <th className="px-2 py-1.5 font-medium">指纹</th>
                      <th className="py-1.5 pr-3.5 pl-2 text-right font-medium">结果</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {ALL_DEEP_CHECKS.map((id) => {
                      const item = deepRes.checks[id];
                      if (!item) return null;
                      const meta = DEEP_CHECK_META[id];
                      const st = getStatusStyles(item.status);
                      const StatusIcon = st.Icon;
                      return (
                        <tr key={id} className="align-top">
                          <td className="py-2 pr-2 pl-3.5">
                            <div className={`font-medium ${DRAWER_INK}`}>{meta.shortLabel}</div>
                            <div className={`mt-0.5 text-[10.5px] leading-snug ${DRAWER_MUTED}`}>{item.detail}</div>
                          </td>
                          <td className="px-2 py-2 font-mono text-[11px] text-slate-700 dark:text-slate-200">
                            {formatMetricSummary(id, item)}
                          </td>
                          <td className="max-w-[120px] truncate px-2 py-2 font-mono text-[10.5px] text-slate-500 dark:text-slate-400" title={item.returnedModel || undefined}>
                            {item.returnedModel || "—"}
                          </td>
                          <td className="py-2 pr-3.5 pl-2 text-right whitespace-nowrap">
                            <span className={`inline-flex whitespace-nowrap items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${st.badge}`}>
                              <StatusIcon className={`size-3 shrink-0 ${st.iconCls}`} />
                              {st.label}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>
          );
        })()}
      </div>
    </SideDrawer>
  );
}
