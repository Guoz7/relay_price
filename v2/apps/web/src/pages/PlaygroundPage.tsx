import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "wouter";
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Code2,
  Coins,
  Copy,
  Eye,
  EyeOff,
  FileJson,
  Gauge,
  KeyRound,
  Languages,
  Loader2,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Trophy,
  XCircle,
  Zap,
} from "lucide-react";
import {
  fmtMoney,
  type PlaygroundChannelResult,
  type PlaygroundConfigResponse,
  type PlaygroundRunRequest,
  type PlaygroundRunResponse,
  type PlaygroundTemplateId,
} from "@relay/shared";
import {
  fetchPlaygroundConfig,
  PlaygroundApiError,
  runPlaygroundCompare,
} from "../lib/playground-api";
import { appStore, useAppStore } from "../lib/store";
import { ToolsSubNav } from "../components/ToolsSubNav";

type PlaygroundTab = "platform" | "byok";

interface ByokStationDraft {
  uid: string;
  label: string;
  baseUrl: string;
  apiKey: string;
  modelName: string;
  protocol: "openai" | "anthropic";
  inputCnyPerM: string;
  outputCnyPerM: string;
  showKey: boolean;
}

const FALLBACK_MODELS: PlaygroundConfigResponse["models"] = [
  {
    slug: "deepseek-v3.2",
    displayName: "DeepSeek V3.2",
    note: "通用推理与代码主力，适合横向检验真假模型与首字速度",
  },
  {
    slug: "deepseek-v4.1-flash",
    displayName: "DeepSeek V4.1 Flash",
    note: "高频性价比通道，实测首字延迟、吞吐与 1:1 费用透明度",
  },
  {
    slug: "claude-sonnet-5-5",
    displayName: "Claude Sonnet 5.5",
    note: "Coding Agent 重度主力，重点核验真实回显模型与长输出速度",
  },
];

const FALLBACK_TEMPLATES: PlaygroundConfigResponse["templates"] = [
  {
    id: "code_debug",
    label: "代码排错",
    description: "固定防刷模板：定位下方短代码中的潜在 Bug 并给出最小修复补丁",
    defaultSnippet:
      "async function fetchRetry(url, n = 3) {\n  for (let i = 0; i <= n; i++) {\n    const r = await fetch(url);\n    if (r.ok) return r.json();\n  }\n}\n// 找出边界问题并给出 10 行以内修复版",
    maxSnippetChars: 600,
  },
  {
    id: "tech_translate",
    label: "技术翻译",
    description: "固定防刷模板：精准中英技术文档互译，保留术语与接口字段原名",
    defaultSnippet:
      "When stream=true, measure TTFT at the first non-empty delta chunk rather than HTTP response headers, and always abort stalled upstream connections before worker timeout.",
    maxSnippetChars: 600,
  },
  {
    id: "json_extract",
    label: "JSON 结构化提取",
    description: "固定防刷模板：抽取严格 JSON 字段，检验指令遵循与防降智表现",
    defaultSnippet:
      "从以下工单摘要提取严格 JSON（键名: model, http_status, ttft_ms, action）：\n用户反馈调用 deepseek-v3.2 时某站点返回 429，切备用通道后首字耗时 480ms 恢复正常，建议将默认分组切回 default。",
    maxSnippetChars: 600,
  },
];

const TEMPLATE_ICON_MAP: Record<PlaygroundTemplateId, typeof Code2> = {
  code_debug: Code2,
  tech_translate: Languages,
  json_extract: FileJson,
};

const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let turnstileScriptPromise: Promise<void> | null = null;

function loadTurnstileScriptOnce(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (turnstileScriptPromise) return turnstileScriptPromise;

  turnstileScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]`,
    );
    if (existing) {
      if (window.turnstile) {
        resolve();
        return;
      }
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("Turnstile script error")), {
        once: true,
      });
      return;
    }

    const s = document.createElement("script");
    s.src = TURNSTILE_SCRIPT_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => {
      turnstileScriptPromise = null;
      reject(new Error("Turnstile script load failed"));
    };
    document.head.appendChild(s);
  });

  return turnstileScriptPromise;
}

function PlaygroundTurnstile({
  sitekey,
  resetNonce,
  onToken,
}: {
  sitekey: string;
  resetNonce: number;
  onToken: (token: string | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  const [verified, setVerified] = useState(false);
  const [loadErr, setLoadErr] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setVerified(false);
    setLoadErr(false);
    onTokenRef.current(null);

    void loadTurnstileScriptOnce()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        containerRef.current.innerHTML = "";
        const isDark = document.documentElement.classList.contains("dark");
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey,
          action: "playground",
          theme: isDark ? "dark" : "light",
          size: "flexible",
          callback: (token: string) => {
            if (cancelled) return;
            setVerified(true);
            setLoadErr(false);
            onTokenRef.current(token);
          },
          "expired-callback": () => {
            if (cancelled) return;
            setVerified(false);
            onTokenRef.current(null);
          },
          "error-callback": () => {
            if (cancelled) return;
            setVerified(false);
            setLoadErr(true);
            onTokenRef.current(null);
          },
        });
      })
      .catch(() => {
        if (!cancelled) {
          setLoadErr(true);
          onTokenRef.current(null);
        }
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore widget cleanup error
        }
      }
      widgetIdRef.current = null;
    };
  }, [sitekey]);

  useEffect(() => {
    if (resetNonce === 0) return;
    setVerified(false);
    onTokenRef.current(null);
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // ignore widget reset error
      }
    }
  }, [resetNonce]);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11.5px]">
        <span className="font-semibold text-slate-700 dark:text-slate-300">
          防刷人机安全验证（Cloudflare Turnstile）
        </span>
        {verified && (
          <span className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400">
            <ShieldCheck className="h-3.5 w-3.5" /> 验证通过
          </span>
        )}
      </div>
      <div
        ref={containerRef}
        className="min-h-[65px] w-full overflow-hidden rounded-xl border border-slate-200/90 bg-slate-50/70 p-1 dark:border-slate-800 dark:bg-slate-950/60"
      />
      {loadErr && (
        <p className="flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          Turnstile 验证组件加载异常，请检查网络拦截插件后刷新重试。
        </p>
      )}
    </div>
  );
}

function normalizeUrlInput(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s}`;
}

function makeDraftStation(index: number, modelName: string): ByokStationDraft {
  const suffix = String.fromCharCode(65 + (index % 26));
  return {
    uid: `st_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 6)}`,
    label: `对比通道 ${suffix}`,
    baseUrl: "",
    apiKey: "",
    modelName,
    protocol: modelName.toLowerCase().includes("claude") ? "anthropic" : "openai",
    inputCnyPerM: "",
    outputCnyPerM: "",
    showKey: false,
  };
}

function parseOptionalPrice(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 5000) return null;
  return n;
}

function formatRunCost(cny: number | null): string {
  if (cny == null || !Number.isFinite(cny)) return "未提供单价";
  if (cny === 0) return "¥0";
  if (cny < 0.0001) return "<¥0.0001";
  return fmtMoney(cny);
}

function buildSetupLinkForResult(
  res: PlaygroundChannelResult,
  requestedModel: string,
  mode: "platform_pool" | "byok",
  fullBaseUrl?: string,
  groupName?: string,
): string {
  const qs = new URLSearchParams();
  if (res.isSelfOperated) {
    qs.set("mode", "onekey");
  } else {
    qs.set("mode", "custom");
  }
  if (fullBaseUrl && fullBaseUrl.trim()) {
    qs.set("baseUrl", fullBaseUrl.trim());
  } else if (res.domain && !res.domain.includes(" ")) {
    qs.set("baseUrl", res.domain.startsWith("http") ? res.domain : `https://${res.domain}`);
  }
  if (res.label) qs.set("name", res.label);
  qs.set("model", requestedModel);
  if (res.rawModelEcho) {
    qs.set("rawModel", res.rawModelEcho);
  } else if (mode === "platform_pool") {
    qs.set("rawModel", requestedModel);
  }
  if (groupName && groupName.trim().toLowerCase() !== "default") {
    qs.set("group", groupName.trim());
  }
  return `/setup?${qs.toString()}`;
}

export function PlaygroundPage() {
  const searchStr = useSearch();
  const qc = useQueryClient();
  const { vault } = useAppStore();

  const configQ = useQuery({
    queryKey: ["playground-config"],
    queryFn: fetchPlaygroundConfig,
    staleTime: 30_000,
    retry: 1,
  });

  const config = configQ.data;
  const models = config?.models.length ? config.models : FALLBACK_MODELS;
  const templates = config?.templates.length ? config.templates : FALLBACK_TEMPLATES;
  const channels = config?.channels ?? [];

  const [activeTab, setActiveTab] = useState<PlaygroundTab>("byok");
  const userPickedTabRef = useRef(false);
  const [showQuotaRules, setShowQuotaRules] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string>("deepseek-v3.2");
  const [templateId, setTemplateId] = useState<PlaygroundTemplateId>("code_debug");
  const [snippet, setSnippet] = useState<string>(FALLBACK_TEMPLATES[0]!.defaultSnippet);
  const [snippetTouched, setSnippetTouched] = useState(false);

  const [selectedChannelIds, setSelectedChannelIds] = useState<string[]>([]);
  const [sourceContext, setSourceContext] = useState<{
    name?: string;
    group?: string;
    baseUrl?: string;
    model?: string;
    rawModel?: string;
  } | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetNonce, setTurnstileResetNonce] = useState(0);

  const [byokStations, setByokStations] = useState<ByokStationDraft[]>(() => [
    makeDraftStation(0, "deepseek-v3.2"),
    makeDraftStation(1, "deepseek-v3.2"),
  ]);

  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<{ message: string; status: number; code: string } | null>(
    null,
  );
  const [runResult, setRunResult] = useState<PlaygroundRunResponse | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Sync URL query params (?model=, ?mode=byok, ?baseUrl=, ?name=, ?rawModel=, ?group=)
  useEffect(() => {
    const qs = new URLSearchParams(searchStr);
    const qModel = qs.get("model")?.trim();
    const qMode = qs.get("mode")?.trim() || qs.get("tab")?.trim();
    const qBaseUrl = qs.get("baseUrl")?.trim();
    const qName = qs.get("name")?.trim();
    const qRawModel = qs.get("rawModel")?.trim();
    const qGroup = qs.get("group")?.trim();

    if (qName || qBaseUrl || qGroup || qRawModel) {
      setSourceContext({
        name: qName || undefined,
        group: qGroup || undefined,
        baseUrl: qBaseUrl || undefined,
        model: qModel || undefined,
        rawModel: qRawModel || undefined,
      });
    } else {
      setSourceContext(null);
    }

    if (qModel) {
      const matched = models.find((m) => m.slug.toLowerCase() === qModel.toLowerCase());
      const nextModel = matched ? matched.slug : qModel;
      setSelectedModel(nextModel);
      setByokStations((prev) =>
        prev.map((st, idx) =>
          idx === 0 && !st.apiKey
            ? {
                ...st,
                modelName: qRawModel || nextModel,
                protocol: (qRawModel || nextModel).toLowerCase().includes("claude")
                  ? "anthropic"
                  : "openai",
              }
            : st,
        ),
      );
    }

    if (qMode === "byok" || qBaseUrl) {
      userPickedTabRef.current = true;
      setActiveTab("byok");
    } else if (qMode === "platform") {
      userPickedTabRef.current = true;
      setActiveTab("platform");
    }

    if (qBaseUrl || qName || qRawModel) {
      // Auto-match existing station & group key from local/cloud vault if available
      const normBase = qBaseUrl ? qBaseUrl.replace(/\/+$/, "").toLowerCase() : "";
      const normName = qName ? qName.toLowerCase() : "";
      const matchedVault = vault.find((v) => {
        const vOrig = (v.baseUrl || `https://${v.domain}`).replace(/\/+$/, "").toLowerCase();
        if (normBase && vOrig === normBase) return true;
        if (normName && v.name?.trim().toLowerCase() === normName) return true;
        return false;
      });
      const normGrp = (qGroup || "").toLowerCase();
      const matchedKey =
        (normGrp && matchedVault?.keys?.find((k) => (k.groupName || "").trim().toLowerCase() === normGrp && k.apiKey?.trim())) ||
        matchedVault?.keys?.find((k) => k.apiKey?.trim());
      const prefillKey = matchedKey?.apiKey || matchedVault?.apiKey || "";
      const prefillUrl = qBaseUrl ? normalizeUrlInput(qBaseUrl) : matchedVault?.baseUrl || "";

      setByokStations((prev) => {
        const first = prev[0] ?? makeDraftStation(0, qRawModel || qModel || "deepseek-v3.2");
        const updated: ByokStationDraft = {
          ...first,
          baseUrl: prefillUrl || first.baseUrl,
          apiKey: prefillKey || first.apiKey,
          label: qName ? (qGroup ? `${qName} (${qGroup})` : qName) : first.label,
          modelName: qRawModel || qModel || first.modelName,
        };
        return [updated, ...prev.slice(1)];
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchStr]);

  // Sync default snippet from server config once loaded (if user hasn't edited it)
  useEffect(() => {
    if (!config || snippetTouched) return;
    const tpl = config.templates.find((t) => t.id === templateId);
    if (tpl) {
      setSnippet(tpl.defaultSnippet);
    }
  }, [config, templateId, snippetTouched]);

  // Auto-select platform pool only when live-ready & user hasn't explicitly chosen a mode
  useEffect(() => {
    if (!config || userPickedTabRef.current) return;
    const anyReady = config.channels.some((c) => c.ready && c.remainingBudgetCny > 0);
    if (config.liveReady && anyReady) {
      setActiveTab("platform");
    } else {
      setActiveTab("byok");
    }
  }, [config]);

  // Pre-select ready channels (with remaining daily budget) that support the currently chosen model
  useEffect(() => {
    if (!config) return;
    const readyForModel = config.channels
      .filter(
        (c) =>
          c.ready &&
          c.remainingBudgetCny > 0 &&
          (c.models.length === 0 || c.models.includes(selectedModel)),
      )
      .slice(0, 3)
      .map((c) => c.id);
    if (readyForModel.length > 0) {
      setSelectedChannelIds(readyForModel);
    } else {
      setSelectedChannelIds(
        config.channels
          .filter((c) => c.ready && c.remainingBudgetCny > 0)
          .slice(0, 3)
          .map((c) => c.id),
      );
    }
  }, [config, selectedModel]);

  const activeTemplate = useMemo(
    () => templates.find((t) => t.id === templateId) ?? templates[0]!,
    [templates, templateId],
  );
  const maxSnippetChars = activeTemplate?.maxSnippetChars ?? 600;

  const handleSelectModel = (slug: string) => {
    setSelectedModel(slug);
    setByokStations((prev) =>
      prev.map((st) => ({
        ...st,
        modelName: st.apiKey ? st.modelName : slug,
        protocol: st.apiKey
          ? st.protocol
          : slug.toLowerCase().includes("claude")
            ? "anthropic"
            : "openai",
      })),
    );
  };

  const handleSelectTemplate = (nextId: PlaygroundTemplateId) => {
    setTemplateId(nextId);
    const nextTpl = templates.find((t) => t.id === nextId);
    if (!nextTpl) return;
    const isUsingDefault =
      !snippetTouched || templates.some((t) => t.defaultSnippet.trim() === snippet.trim());
    if (isUsingDefault) {
      setSnippet(nextTpl.defaultSnippet);
      setSnippetTouched(false);
    }
  };

  const handleResetSnippet = () => {
    setSnippet(activeTemplate.defaultSnippet);
    setSnippetTouched(false);
  };

  const togglePlatformChannel = (id: string) => {
    setSelectedChannelIds((prev) => {
      if (prev.includes(id)) {
        return prev.length <= 1 ? prev : prev.filter((item) => item !== id);
      }
      if (prev.length >= 3) return prev;
      return [...prev, id];
    });
  };

  const updateByokStation = (uid: string, patch: Partial<ByokStationDraft>) => {
    setByokStations((prev) => prev.map((st) => (st.uid === uid ? { ...st, ...patch } : st)));
  };

  const addByokStation = () => {
    if (byokStations.length >= 3) return;
    setByokStations((prev) => [...prev, makeDraftStation(prev.length, selectedModel)]);
  };

  const removeByokStation = (uid: string) => {
    if (byokStations.length <= 1) return;
    setByokStations((prev) => prev.filter((st) => st.uid !== uid));
  };

  const applyPresetToSlot = (
    uid: string,
    preset: { label: string; baseUrl: string; apiKey?: string; modelName?: string; protocol?: "openai" | "anthropic" },
  ) => {
    updateByokStation(uid, {
      label: preset.label,
      baseUrl: normalizeUrlInput(preset.baseUrl),
      ...(preset.apiKey !== undefined ? { apiKey: preset.apiKey } : {}),
      ...(preset.modelName ? { modelName: preset.modelName } : {}),
      ...(preset.protocol ? { protocol: preset.protocol } : {}),
    });
  };

  const handleRunPlatform = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunError(null);

    const trimmedSnippet = snippet.trim();
    if (trimmedSnippet.length < 4) {
      setRunError({
        status: 400,
        code: "snippet_too_short",
        message: "请输入至少 4 个字符的测试片段。",
      });
      return;
    }
    if (trimmedSnippet.length > maxSnippetChars) {
      setRunError({
        status: 400,
        code: "snippet_too_long",
        message: `测试片段最多 ${maxSnippetChars} 字（防滥用限制），请适当精简后再试。`,
      });
      return;
    }
    if (!config?.liveReady) {
      setRunError({
        status: 503,
        code: "sandbox_pool_unconfigured",
        message:
          "平台限额体验密钥待绑定上线中，请点击下方一键切换至「自带 Key 即时横向实测（零存储）」。",
      });
      return;
    }
    if (config.turnstileRequired && !turnstileToken) {
      setRunError({
        status: 400,
        code: "turnstile_required",
        message: "请先完成上方 Cloudflare Turnstile 人机验证，再发起免费沙盒实测。",
      });
      return;
    }

    const payload: PlaygroundRunRequest = {
      model: selectedModel,
      templateId,
      snippet: trimmedSnippet,
      ...(selectedChannelIds.length > 0 ? { channelIds: selectedChannelIds } : {}),
      ...(turnstileToken ? { turnstileToken } : {}),
    };

    setRunning(true);
    try {
      const out = await runPlaygroundCompare(payload);
      setRunResult(out);
      void qc.invalidateQueries({ queryKey: ["playground-config"] });
    } catch (err) {
      if (err instanceof PlaygroundApiError) {
        setRunError({ message: err.message, status: err.status, code: err.code });
      } else {
        setRunError({
          message: err instanceof Error ? err.message : "沙盒请求失败，请稍后重试。",
          status: 0,
          code: "unknown",
        });
      }
    } finally {
      setRunning(false);
      if (config?.turnstileRequired) {
        setTurnstileResetNonce((n) => n + 1);
      }
    }
  };

  const handleRunByok = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunError(null);

    const trimmedSnippet = snippet.trim();
    if (trimmedSnippet.length < 4 || trimmedSnippet.length > maxSnippetChars) {
      setRunError({
        status: 400,
        code: "invalid_snippet",
        message: `测试片段长度需在 4 到 ${maxSnippetChars} 字之间。`,
      });
      return;
    }

    // Collect filled stations (ignore completely untouched trailing slots if at least 1 is filled)
    const nonEmpty = byokStations.filter(
      (st) => st.baseUrl.trim() !== "" || st.apiKey.trim() !== "",
    );
    if (nonEmpty.length === 0) {
      setRunError({
        status: 400,
        code: "empty_byok",
        message: "请至少完整填写 1 家中转站的接口地址（Base URL）和 API Key。",
      });
      return;
    }

    const normalizedChannels: NonNullable<PlaygroundRunRequest["byokChannels"]> = [];
    for (let i = 0; i < nonEmpty.length; i++) {
      const st = nonEmpty[i]!;
      const label = st.label.trim() || `对比通道 ${i + 1}`;
      const baseUrl = normalizeUrlInput(st.baseUrl);
      const apiKey = st.apiKey.trim();
      const modelName = st.modelName.trim() || selectedModel;

      try {
        const parsed = new URL(baseUrl);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          throw new Error("bad_proto");
        }
      } catch {
        setRunError({
          status: 400,
          code: "invalid_url",
          message: `「${label}」的接口地址格式不正确，请填写完整 URL（例如 https://agentied.top）。`,
        });
        return;
      }

      if (apiKey.length < 6) {
        setRunError({
          status: 400,
          code: "invalid_key",
          message: `「${label}」的 API Key 长度不足（至少 6 位），请检查是否粘贴完整。`,
        });
        return;
      }

      const inPrice = parseOptionalPrice(st.inputCnyPerM);
      const outPrice = parseOptionalPrice(st.outputCnyPerM);
      if (st.inputCnyPerM.trim() !== "" && inPrice === null) {
        setRunError({
          status: 400,
          code: "invalid_price",
          message: `「${label}」的输入单价格式无效，请输入 0–5000 之间的数字或留空。`,
        });
        return;
      }
      if (st.outputCnyPerM.trim() !== "" && outPrice === null) {
        setRunError({
          status: 400,
          code: "invalid_price",
          message: `「${label}」的输出单价格式无效，请输入 0–5000 之间的数字或留空。`,
        });
        return;
      }

      normalizedChannels.push({
        label,
        baseUrl,
        apiKey,
        modelName,
        protocol: st.protocol,
        ...(inPrice != null ? { inputCnyPerM: inPrice } : {}),
        ...(outPrice != null ? { outputCnyPerM: outPrice } : {}),
      });
    }

    const payload: PlaygroundRunRequest = {
      model: normalizedChannels[0]!.modelName || selectedModel,
      templateId,
      snippet: trimmedSnippet,
      byokChannels: normalizedChannels,
    };

    setRunning(true);
    try {
      const out = await runPlaygroundCompare(payload);
      setRunResult(out);
    } catch (err) {
      if (err instanceof PlaygroundApiError) {
        setRunError({ message: err.message, status: err.status, code: err.code });
      } else {
        setRunError({
          message: err instanceof Error ? err.message : "并行实测失败，请稍后重试。",
          status: 0,
          code: "unknown",
        });
      }
    } finally {
      setRunning(false);
    }
  };

  // Highlight calculations for side-by-side comparison cards
  const highlights = useMemo(() => {
    if (!runResult) return { fastestTtftIds: new Set<string>(), lowestCostIds: new Set<string>() };
    const okRows = runResult.results.filter((r) => r.ok);
    const fastestTtftIds = new Set<string>();
    const lowestCostIds = new Set<string>();

    const ttftCandidates = okRows.filter((r) => r.ttftMs != null && r.ttftMs > 0);
    if (ttftCandidates.length >= 2) {
      const minTtft = Math.min(...ttftCandidates.map((r) => r.ttftMs!));
      ttftCandidates.forEach((r) => {
        if (r.ttftMs === minTtft) fastestTtftIds.add(r.channelId);
      });
    } else if (okRows.length >= 2) {
      const minTotal = Math.min(...okRows.map((r) => r.totalMs));
      okRows.forEach((r) => {
        if (r.totalMs === minTotal) fastestTtftIds.add(r.channelId);
      });
    }

    const costCandidates = okRows.filter((r) => r.estCostCny != null && r.estCostCny >= 0);
    if (costCandidates.length >= 2) {
      const minCost = Math.min(...costCandidates.map((r) => r.estCostCny!));
      const maxCost = Math.max(...costCandidates.map((r) => r.estCostCny!));
      if (maxCost > minCost || minCost >= 0) {
        costCandidates.forEach((r) => {
          if (r.estCostCny === minCost) lowestCostIds.add(r.channelId);
        });
      }
    }

    return { fastestTtftIds, lowestCostIds };
  }, [runResult]);

  const copyText = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1600);
  };

  const dailyCapCny = config?.dailyBudgetPerChannelCny ?? 5;
  const hourlyLimit = config?.hourlyLimitPerIp ?? 3;
  const readyChannelList = channels.filter((c) => c.ready);
  const allChannelsDepleted =
    readyChannelList.length > 0 && readyChannelList.every((c) => c.remainingBudgetCny <= 0);
  const liveReady = Boolean(config?.liveReady) && !allChannelsDepleted;

  return (
    <div className="min-w-0 space-y-2 pb-10">
      {/* Ultra-Compact Top Command Bar (100% aligned with MarketPage `/` ~48px density) */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 sm:gap-x-4 sm:gap-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 sm:gap-x-3 sm:gap-y-1">
          <h1 className="whitespace-nowrap text-[20px] font-semibold leading-tight text-slate-900 sm:text-[22px] dark:text-white">
            多渠道实测沙盒
          </h1>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] leading-tight text-slate-500 tnum dark:text-slate-400">
            <span className="font-semibold text-emerald-700 dark:text-emerald-400">BYOK 零存储就绪</span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span>1–3 路并发测 TTFT / tok/s / 原始回显 / 单次费</span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            {configQ.isLoading ? (
              <span className="inline-flex items-center gap-1 text-slate-400">
                <Loader2 className="h-3 w-3 animate-spin" /> 同步免费池…
              </span>
            ) : liveReady ? (
              <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                平台免费池在线 ({readyChannelList.filter((c) => c.remainingBudgetCny > 0).length}/{channels.length})
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                {allChannelsDepleted ? "免费池今日配额已满" : "免费池待绑定"}
              </span>
            )}
            <button
              type="button"
              onClick={() => void configQ.refetch()}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
              title="刷新沙盒状态"
              aria-label="刷新沙盒状态"
            >
              <RefreshCw className={`h-3 w-3 ${configQ.isFetching ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        <div className="rp-no-scrollbar -mx-1 flex w-[calc(100%+0.5rem)] min-w-0 flex-nowrap items-center gap-1.5 overflow-x-auto px-1 pb-0.5 sm:mx-0 sm:w-auto sm:max-w-full sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
          <ToolsSubNav className="shrink-0" />
          <button
            type="button"
            onClick={() => appStore.openConfigGenerator({ model: selectedModel })}
            className="inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-blue-200 bg-blue-50/75 px-2.5 py-0.5 text-[11.5px] font-semibold text-blue-700 transition-colors hover:border-blue-300 hover:bg-blue-100 sm:min-h-0 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
          >
            <Zap className="h-3 w-3 shrink-0" />
            <span>一键配客户端</span>
          </button>
          <Link
            href="/community"
            className="inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-slate-200/90 bg-white px-2.5 py-0.5 text-[11.5px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-600 sm:min-h-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          >
            证据流 ↗
          </Link>
        </div>
      </div>

      {/* Contextual honesty banner when arriving from a specific market/detail row */}
      {sourceContext && sourceContext.name && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-[11.5px] ${
            activeTab === "platform"
              ? "border-amber-200/90 bg-amber-50/75 text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/35 dark:text-amber-200"
              : "border-emerald-200/90 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/35 dark:text-emerald-200"
          }`}
        >
          <div className="min-w-0 flex-1 leading-snug">
            {activeTab === "platform" ? (
              <>
                <strong className="font-semibold">
                  当前从「{sourceContext.name}
                  {sourceContext.group ? ` · ${sourceContext.group}` : ""}」带入模型 {sourceContext.rawModel || selectedModel}：
                </strong>
                <span>下方为「平台体验样例池」公共对比通道，结果仅代表样例通道表现，不代表该站真实链路；验证目标站请切到「自带 Key 直连该站」。</span>
              </>
            ) : (
              <>
                <strong className="font-semibold">
                  已锁定目标站「{sourceContext.name}
                  {sourceContext.group ? ` · ${sourceContext.group}` : ""}」· 调用名 {sourceContext.rawModel || selectedModel}
                </strong>
                <span>（仅内存直连，填入该站 Key 即可实测真实首字延迟与输出）</span>
              </>
            )}
          </div>
          {activeTab === "platform" && (
            <button
              type="button"
              onClick={() => {
                userPickedTabRef.current = true;
                setActiveTab("byok");
                setRunError(null);
              }}
              className="shrink-0 rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700"
            >
              切到直连「{sourceContext.name}」→
            </button>
          )}
        </div>
      )}

      {/* Main Single-Layer Terminal Container (100% aligned with MarketPage) */}
      <section className="overflow-hidden rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        {/* Row A: Mode Segmented Control + Quick Model Pills + Progressive Disclosure Quota Rules */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 sm:px-3.5 sm:py-1.5 dark:border-slate-800">
          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 md:w-auto">
            <div className="grid w-full grid-cols-2 rounded-md bg-slate-100 p-0.5 text-[11.5px] sm:inline-flex sm:w-auto dark:bg-slate-800/90" role="tablist" aria-label="实测模式">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "byok"}
                onClick={() => {
                  userPickedTabRef.current = true;
                  setActiveTab("byok");
                  setRunError(null);
                }}
                className={`inline-flex min-h-[34px] items-center justify-center gap-1 whitespace-nowrap rounded px-2 py-0.5 font-semibold transition-all sm:min-h-0 sm:px-2.5 ${
                  activeTab === "byok"
                    ? "bg-white text-emerald-700 shadow-2xs dark:bg-slate-700 dark:text-emerald-300"
                    : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                }`}
              >
                <KeyRound className="h-3 w-3 shrink-0" />
                <span>自带 Key 并行对比</span>
                <span className="hidden rounded bg-emerald-50 px-1 text-[9.5px] font-medium text-emerald-700 sm:inline dark:bg-emerald-950/70 dark:text-emerald-300">
                  零存储
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "platform"}
                onClick={() => {
                  userPickedTabRef.current = true;
                  setActiveTab("platform");
                  setRunError(null);
                }}
                className={`inline-flex min-h-[34px] items-center justify-center gap-1 whitespace-nowrap rounded px-2 py-0.5 font-semibold transition-all sm:min-h-0 sm:px-2.5 ${
                  activeTab === "platform"
                    ? "bg-white text-blue-600 shadow-2xs dark:bg-slate-700 dark:text-blue-300"
                    : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                }`}
              >
                <Zap className="h-3 w-3 shrink-0" />
                <span>平台免费体验池</span>
                {!liveReady && (
                  <span className="hidden rounded bg-slate-200/80 px-1 text-[9.5px] font-normal text-slate-500 sm:inline dark:bg-slate-700 dark:text-slate-400">
                    {allChannelsDepleted ? "已满" : "待绑定"}
                  </span>
                )}
              </button>
            </div>

            <span className="hidden md:inline text-slate-200 dark:text-slate-700">|</span>

            {/* Flagship Model Pills */}
            <div className="rp-no-scrollbar -mx-1 flex w-[calc(100%+0.5rem)] flex-nowrap items-center gap-1 overflow-x-auto px-1 sm:mx-0 sm:w-auto sm:flex-wrap sm:overflow-visible sm:px-0">
              <span className="shrink-0 text-[11px] font-medium text-slate-400">模型</span>
              {models.map((m) => {
                const active = selectedModel === m.slug;
                return (
                  <button
                    key={m.slug}
                    type="button"
                    onClick={() => handleSelectModel(m.slug)}
                    title={m.note}
                    className={`min-h-[32px] shrink-0 whitespace-nowrap rounded-md px-2.5 py-0.5 text-[11.5px] font-medium transition-colors sm:min-h-0 sm:px-2 ${
                      active
                        ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200/80 dark:bg-blue-950/70 dark:text-blue-300 dark:ring-blue-800"
                        : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                    }`}
                  >
                    {m.displayName}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex w-full min-w-0 items-center justify-between gap-1.5 sm:w-auto sm:shrink-0">
            {/* Compact Template Switcher */}
            <div className="rp-no-scrollbar flex min-w-0 flex-1 flex-nowrap overflow-x-auto rounded-md border border-slate-200/90 bg-slate-50/80 p-0.5 text-[11px] sm:inline-flex sm:flex-initial dark:border-slate-700 dark:bg-slate-950/60">
              {templates.map((tpl) => {
                const Icon = TEMPLATE_ICON_MAP[tpl.id] ?? Code2;
                const active = templateId === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => handleSelectTemplate(tpl.id)}
                    title={tpl.description}
                    className={`inline-flex min-h-[30px] shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 font-medium transition-colors sm:min-h-0 ${
                      active
                        ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-800 dark:text-white"
                        : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                    }`}
                  >
                    <Icon className="h-3 w-3 shrink-0" />
                    <span>{tpl.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowQuotaRules((v) => !v)}
              aria-expanded={showQuotaRules}
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-md border border-slate-200/90 bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-600 hover:border-slate-300 sm:min-h-0 sm:px-2 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            >
              <span>规则</span>
              {showQuotaRules ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          </div>
        </div>

        {/* L1 Collapsible Rules Strip (Progressive Disclosure) */}
        {showQuotaRules && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/85 px-3.5 py-2 text-[11.5px] text-slate-600 tnum dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="inline-flex items-center gap-1">
                <Lock className="h-3.5 w-3.5 text-emerald-600" />
                BYOK 密钥仅本次内存转发，绝不写库/日志；内置 SSRF 防护，仅放行公网 HTTPS 中转站。
              </span>
              <span className="inline-flex items-center gap-1">
                <Coins className="h-3.5 w-3.5 text-blue-600" />
                平台免费池：¥{dailyCapCny}/通道/日 · {hourlyLimit} 次/IP/时
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5 text-slate-400" />
                单次固定 max_tokens=256 · 18 秒超时保护
              </span>
            </div>
          </div>
        )}

        {/* 5:7 High-Density Split Workbench (Controls Left, Live Results Right — zero scroll to run!) */}
        <div className="grid grid-cols-1 divide-y divide-slate-100 lg:grid-cols-12 lg:divide-x lg:divide-y-0 dark:divide-slate-800">
          {/* LEFT PANE (5 cols): Controls */}
          <div className="min-w-0 p-3 sm:p-3.5 lg:col-span-5">
            {activeTab === "byok" ? (
              <form onSubmit={handleRunByok} className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                    待对比通道（{byokStations.length}/3 路并行）
                  </span>
                  {byokStations.length < 3 && (
                    <button
                      type="button"
                      onClick={addByokStation}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-blue-200 bg-blue-50/75 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 sm:min-h-0 sm:px-2 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
                    >
                      <Plus className="h-3 w-3" /> 添加对比站
                    </button>
                  )}
                </div>

                <div className="space-y-2.5">
                  {byokStations.map((st, idx) => (
                    <div
                      key={st.uid}
                      className="min-w-0 rounded-lg border border-slate-200/85 bg-slate-50/55 p-2.5 dark:border-slate-800 dark:bg-slate-950/45"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-initial">
                          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-slate-900 font-mono text-[10.5px] font-bold text-white dark:bg-slate-100 dark:text-slate-900">
                            {idx + 1}
                          </span>
                          <input
                            type="text"
                            maxLength={40}
                            value={st.label}
                            onChange={(e) => updateByokStation(st.uid, { label: e.target.value })}
                            placeholder={`通道 ${idx + 1}`}
                            className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 py-0.5 text-[16px] font-semibold text-slate-900 outline-none hover:border-slate-300 focus:border-blue-500 focus:bg-white sm:w-28 sm:flex-initial sm:text-[12px] dark:text-white dark:focus:bg-slate-900"
                          />
                        </div>
                        <div className="rp-no-scrollbar flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto sm:flex-wrap sm:overflow-visible">
                          <button
                            type="button"
                            onClick={() =>
                              applyPresetToSlot(st.uid, {
                                label: "Agentied API",
                                baseUrl: "https://agentied.top",
                                modelName: selectedModel,
                              })
                            }
                            className="min-h-[28px] shrink-0 whitespace-nowrap rounded border border-slate-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-slate-600 hover:border-blue-400 hover:text-blue-600 sm:min-h-0 sm:px-1.5 sm:text-[10px] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                          >
                            填 Agentied
                          </button>
                          {vault.slice(0, 3).map((v) => (
                            <button
                              key={v.domain}
                              type="button"
                              onClick={() =>
                                applyPresetToSlot(st.uid, {
                                  label: v.name || v.domain,
                                  baseUrl: v.baseUrl || `https://${v.domain}`,
                                  apiKey: v.keys?.[0]?.apiKey || v.apiKey || "",
                                  modelName: v.model || selectedModel,
                                  protocol: v.protocol || "openai",
                                })
                              }
                              className="min-h-[28px] max-w-[104px] shrink-0 truncate rounded border border-indigo-200/80 bg-indigo-50/60 px-2 py-0.5 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-100 sm:min-h-0 sm:max-w-[92px] sm:px-1.5 sm:text-[10px] dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300"
                              title={`从加密站点库一键带入 ${v.name || v.domain}`}
                            >
                              {v.name || v.domain}
                            </button>
                          ))}
                          {byokStations.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeByokStation(st.uid)}
                              className="shrink-0 rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 sm:p-0.5"
                              aria-label="移除该通道"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-1.5">
                        <input
                          type="text"
                          value={st.baseUrl}
                          onChange={(e) => updateByokStation(st.uid, { baseUrl: e.target.value })}
                          placeholder="Base URL（如 https://agentied.top）"
                          className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 font-mono text-[16px] text-slate-900 outline-none focus:border-blue-500 sm:py-1 sm:text-[11.5px] dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                        />
                        <div className="relative">
                          <input
                            type={st.showKey ? "text" : "password"}
                            value={st.apiKey}
                            onChange={(e) => updateByokStation(st.uid, { apiKey: e.target.value })}
                            placeholder="API Key (sk-...)"
                            autoComplete="off"
                            className="w-full rounded-md border border-slate-200 bg-white py-2 pr-9 pl-2.5 font-mono text-[16px] text-slate-900 outline-none focus:border-blue-500 sm:py-1 sm:pr-7 sm:text-[11.5px] dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          />
                          <button
                            type="button"
                            onClick={() => updateByokStation(st.uid, { showKey: !st.showKey })}
                            className="absolute top-1/2 right-1 -translate-y-1/2 rounded p-1.5 text-slate-400 hover:text-slate-600 sm:right-1.5 sm:p-0"
                            aria-label={st.showKey ? "隐藏 Key" : "显示 Key"}
                          >
                            {st.showKey ? <EyeOff className="h-4 w-4 sm:h-3.5 sm:w-3.5" /> : <Eye className="h-4 w-4 sm:h-3.5 sm:w-3.5" />}
                          </button>
                        </div>
                        <input
                          type="text"
                          list="rp-pg-byok-models"
                          value={st.modelName}
                          onChange={(e) => updateByokStation(st.uid, { modelName: e.target.value })}
                          placeholder="原始模型 ID（如 deepseek-v3.2）"
                          className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 font-mono text-[16px] text-slate-900 outline-none focus:border-blue-500 sm:py-1 sm:text-[11.5px] dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                        />
                        <select
                          value={st.protocol}
                          onChange={(e) =>
                            updateByokStation(st.uid, { protocol: e.target.value as "openai" | "anthropic" })
                          }
                          className="w-full rounded-md border border-slate-200 bg-white px-2 py-2 text-[16px] text-slate-900 outline-none focus:border-blue-500 sm:py-1 sm:text-[11.5px] dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                        >
                          <option value="openai">OpenAI (/v1/chat/completions)</option>
                          <option value="anthropic">Anthropic (/v1/messages)</option>
                        </select>
                      </div>

                      {/* L1 Progressive Disclosure: optional pricing inputs */}
                      <details className="mt-1.5">
                        <summary className="cursor-pointer select-none py-1 text-[11px] text-slate-400 hover:text-slate-600 sm:py-0 sm:text-[10.5px] dark:hover:text-slate-300">
                          单价估算参数（可选 · 填后自动算单次实付费用）
                        </summary>
                        <div className="mt-1.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          <input
                            type="number"
                            min={0}
                            max={5000}
                            step="any"
                            value={st.inputCnyPerM}
                            onChange={(e) => updateByokStation(st.uid, { inputCnyPerM: e.target.value })}
                            placeholder="输入 ¥/百万 tok"
                            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 font-mono text-[16px] outline-none focus:border-blue-500 sm:px-2 sm:py-1 sm:text-[11px] dark:border-slate-700 dark:bg-slate-900"
                          />
                          <input
                            type="number"
                            min={0}
                            max={5000}
                            step="any"
                            value={st.outputCnyPerM}
                            onChange={(e) => updateByokStation(st.uid, { outputCnyPerM: e.target.value })}
                            placeholder="输出 ¥/百万 tok"
                            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 font-mono text-[16px] outline-none focus:border-blue-500 sm:px-2 sm:py-1 sm:text-[11px] dark:border-slate-700 dark:bg-slate-900"
                          />
                        </div>
                      </details>
                    </div>
                  ))}
                </div>

                <datalist id="rp-pg-byok-models">
                  <option value="deepseek-v3.2" />
                  <option value="deepseek-v4.1-flash" />
                  <option value="claude-sonnet-5-5" />
                  <option value="claude-opus-5-5" />
                  <option value="gpt-6.2-sol" />
                  <option value="gpt-6-astra" />
                  <option value="gemini-4-carbon" />
                </datalist>

                {/* Shared Snippet + Primary Run Action */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      同题对比片段（{activeTemplate.label} · {snippet.length}/{maxSnippetChars} 字）
                    </span>
                    <button
                      type="button"
                      onClick={handleResetSnippet}
                      className="inline-flex items-center gap-0.5 text-slate-400 hover:text-blue-600"
                    >
                      <RotateCcw className="h-3 w-3" /> 恢复默认
                    </button>
                  </div>
                  <textarea
                    rows={3}
                    maxLength={maxSnippetChars}
                    value={snippet}
                    onChange={(e) => {
                      setSnippet(e.target.value);
                      setSnippetTouched(true);
                    }}
                    placeholder="输入测试代码、翻译段落或提取文本（4–600 字）…"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2 font-mono text-[16px] leading-relaxed text-slate-900 outline-none focus:border-emerald-500 focus:bg-white sm:text-[11.5px] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>

                <button
                  type="submit"
                  disabled={running}
                  className="inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2.5 text-[14px] font-semibold text-white shadow-2xs transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-55 sm:min-h-0 sm:py-2 sm:text-[12.5px]"
                >
                  {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                  {running ? "正在并发实测全部通道…" : "一键并发实测（零存储）"}
                </button>
              </form>
            ) : (
              <form onSubmit={handleRunPlatform} className="space-y-3">
                {!configQ.isLoading && config && !liveReady && (
                  <div className="flex flex-col items-start justify-between gap-2 rounded-lg border border-amber-200/90 bg-amber-50/80 px-3 py-2 text-[11.5px] text-amber-900 sm:flex-row sm:items-center dark:border-amber-800/80 dark:bg-amber-950/35 dark:text-amber-200">
                    <span className="inline-flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                      {allChannelsDepleted
                        ? "今日免费池配额已用完（UTC 次日重置）"
                        : "当前环境平台免费池密钥待绑定上线，绝不模拟伪造输出"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        userPickedTabRef.current = true;
                        setActiveTab("byok");
                        setRunError(null);
                      }}
                      className="inline-flex min-h-[36px] w-full shrink-0 items-center justify-center rounded-md bg-amber-600 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-amber-700 sm:min-h-0 sm:w-auto sm:text-[11px]"
                    >
                      切回自带 Key →
                    </button>
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="font-semibold text-slate-800 dark:text-slate-100">平台体验通道（选 1–3 条）</span>
                    <span className="text-[10.5px] text-slate-400">同标准计时 · 公开可验</span>
                  </div>
                  {channels.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-200 px-3 py-3 text-[11.5px] text-slate-400 dark:border-slate-700">
                      {configQ.isLoading ? "正在读取通道配额…" : "暂未绑定平台免费体验通道密钥。"}
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200/85 dark:divide-slate-800 dark:border-slate-800">
                      {channels.map((ch) => {
                        const checked = selectedChannelIds.includes(ch.id);
                        const supportsModel = ch.models.length === 0 || ch.models.includes(selectedModel);
                        const depleted = ch.ready && ch.remainingBudgetCny <= 0;
                        const selectable = ch.ready && !depleted && supportsModel;
                        return (
                          <label
                            key={ch.id}
                            className={`flex items-center justify-between gap-2 px-2.5 py-2 text-[11.5px] ${
                              !selectable ? "cursor-not-allowed bg-slate-50/70 opacity-65 dark:bg-slate-950/40" : "cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40"
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked && selectable}
                                disabled={!selectable}
                                onChange={() => togglePlatformChannel(ch.id)}
                                className="h-3.5 w-3.5 rounded accent-blue-600"
                              />
                              <span className="truncate font-semibold text-slate-800 dark:text-slate-100">{ch.label}</span>
                              <code className="hidden sm:inline truncate text-[10.5px] text-slate-400">{ch.domain}</code>
                            </div>
                            <div className="flex items-center gap-2 shrink-0 tnum">
                              <span className="font-mono text-[10.5px] text-slate-500">
                                ¥{ch.remainingBudgetCny.toFixed(2)}/{ch.dailyBudgetCny.toFixed(0)}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                  ch.ready && !depleted
                                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                    : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                                }`}
                              >
                                {depleted ? "已满" : ch.ready ? "就绪" : "待绑定"}
                              </span>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      评测片段（{activeTemplate.label} · {snippet.length}/{maxSnippetChars} 字）
                    </span>
                    <button
                      type="button"
                      onClick={handleResetSnippet}
                      className="inline-flex items-center gap-0.5 text-slate-400 hover:text-blue-600"
                    >
                      <RotateCcw className="h-3 w-3" /> 恢复默认
                    </button>
                  </div>
                  <textarea
                    rows={3}
                    maxLength={maxSnippetChars}
                    value={snippet}
                    onChange={(e) => {
                      setSnippet(e.target.value);
                      setSnippetTouched(true);
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-2 font-mono text-[16px] leading-relaxed text-slate-900 outline-none focus:border-blue-500 focus:bg-white sm:text-[11.5px] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>

                {config?.turnstileRequired && config.turnstileSitekey && (
                  <PlaygroundTurnstile
                    sitekey={config.turnstileSitekey}
                    resetNonce={turnstileResetNonce}
                    onToken={setTurnstileToken}
                  />
                )}

                <button
                  type="submit"
                  disabled={
                    running ||
                    !liveReady ||
                    selectedChannelIds.length === 0 ||
                    (Boolean(config?.turnstileRequired) && !turnstileToken)
                  }
                  className="inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2.5 text-[14px] font-semibold text-white shadow-2xs transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-55 sm:min-h-0 sm:py-2 sm:text-[12.5px]"
                >
                  {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                  {running
                    ? "正在并行请求多渠道真实接口…"
                    : !liveReady
                      ? "平台免费池待绑定（请切左侧自带 Key）"
                      : `发起免注册并行实测（${selectedChannelIds.length} 通道）`}
                </button>
              </form>
            )}

            {runError && (
              <div className="mt-3 flex items-start justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50/80 px-3 py-2 text-[11.5px] text-rose-900 dark:border-rose-900/70 dark:bg-rose-950/35 dark:text-rose-200">
                <div className="flex items-start gap-1.5">
                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
                  <span>
                    <strong>实测未执行{runError.status > 0 ? ` (${runError.status})` : ""}：</strong>
                    {runError.message}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* RIGHT PANE (7 cols): Live Comparison Stage */}
          <div className="min-w-0 bg-slate-50/35 p-3 sm:p-3.5 lg:col-span-7 dark:bg-slate-950/30">
            {!runResult ? (
              <div className="flex h-full flex-col justify-between gap-3">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                      <Activity className="h-4 w-4 text-blue-600" />
                      实时实测结果对比台
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                      <Gauge className="h-3.5 w-3.5" /> 全真实回执 · 无模拟造假
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 tnum">
                    {[
                      ["TTFT 首字延迟", "ms 级真实首块到达"],
                      ["输出吞吐", "真实 tok/s 速率"],
                      ["原始模型回显", "核对是否改名/降级"],
                      ["单次实测费用", "按实际 usage 核算"],
                    ].map(([title, sub]) => (
                      <div
                        key={title}
                        className="rounded-lg border border-slate-200/80 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">{title}</div>
                        <div className="mt-1 text-[10.5px] text-slate-400">{sub}</div>
                      </div>
                    ))}
                  </div>

                  <div className="rounded-lg border border-dashed border-slate-200/90 bg-white/80 p-4 text-[12px] text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                    <div className="font-semibold text-slate-700 dark:text-slate-200">
                      在左侧填入 1–3 家中转站的 Base URL 与 Key（或直接点你加密库里的站名一键带入），点击「一键并发实测」：
                    </div>
                    <ul className="mt-2 list-disc space-y-1 pl-4 text-[11.5px]">
                      <li>同时向多站发出完全相同的题目，自动高亮<strong>最快首字 TTFT</strong> 与<strong>单次费用最低</strong>通道；</li>
                      <li>直接展示上游返回的原始 <code className="font-mono">model</code> 字段，与请求名不符时自动标黄提醒；</li>
                      <li>测完胜出通道可一键唤起<strong>客户端配置生成器</strong>（Claude Code / Codex / Cursor / Cherry Studio）。</li>
                    </ul>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2.5 text-[11px] text-slate-500 dark:border-slate-800">
                  <span>选好站点想统一管多站密码、Cookie 与 Key？</span>
                  <div className="flex items-center gap-2">
                    <Link href="/verify" className="font-semibold text-blue-600 hover:underline dark:text-blue-400">
                      进入 Key 验真工作台 →
                    </Link>
                    <Link href="/api" className="font-medium text-slate-600 hover:text-blue-600 dark:text-slate-300">
                      查看自营聚合 API ↗
                    </Link>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-[12px]">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
                      <Activity className="h-4 w-4 text-blue-600" />
                      实测结果（{runResult.results.length} 路）
                    </span>
                    <code className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                      {runResult.model}
                    </code>
                    <span className="text-[11px] text-slate-400 tnum">
                      {new Date(runResult.testedAt).toLocaleTimeString("zh-CN")}
                      {runResult.hourlyRemaining != null && ` · 本小时余 ${runResult.hourlyRemaining} 次`}
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-400">
                    <ShieldCheck className="h-3.5 w-3.5" /> 真实接口回执
                  </span>
                </div>

                <div
                  className={`grid grid-cols-1 gap-2.5 ${
                    runResult.results.length >= 2 ? "xl:grid-cols-2" : ""
                  }`}
                >
                  {runResult.results.map((item) => {
                    const isFastest = highlights.fastestTtftIds.has(item.channelId);
                    const isCheapest = highlights.lowestCostIds.has(item.channelId);
                    const echoDiffers =
                      Boolean(item.rawModelEcho) &&
                      item.rawModelEcho!.toLowerCase() !== runResult.model.toLowerCase();

                    return (
                      <article
                        key={item.channelId}
                        className={`flex min-w-0 flex-col justify-between rounded-lg border bg-white p-3 dark:bg-slate-900 ${
                          !item.ok
                            ? "border-rose-200 dark:border-rose-900/70"
                            : isFastest || isCheapest
                              ? "border-emerald-300 ring-1 ring-emerald-400/20 dark:border-emerald-800"
                              : "border-slate-200/85 dark:border-slate-800"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <h3 className="truncate text-[13px] font-bold text-slate-900 dark:text-white">
                                  {item.label}
                                </h3>
                                {isFastest && (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
                                    <Trophy className="h-2.5 w-2.5" /> 最快
                                  </span>
                                )}
                                {isCheapest && (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-800 dark:bg-blue-900/60 dark:text-blue-200">
                                    <Coins className="h-2.5 w-2.5" /> 最省
                                  </span>
                                )}
                              </div>
                              <div className="truncate font-mono text-[10.5px] text-slate-400">{item.domain}</div>
                            </div>
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold tnum ${
                                item.ok
                                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                  : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                              }`}
                            >
                              {item.ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                              {item.ok ? `${item.httpStatus || 200}` : `${item.httpStatus || "超时"}`}
                            </span>
                          </div>

                          <div className="mt-2 grid grid-cols-2 gap-2 rounded-md bg-slate-50 p-2 text-center tnum sm:grid-cols-4 sm:gap-1.5 dark:bg-slate-950/60">
                            <div className="min-w-0">
                              <div className="text-[10px] text-slate-400">TTFT</div>
                              <div className={`font-mono text-[12px] font-bold ${isFastest ? "text-emerald-600" : "text-slate-900 dark:text-white"}`}>
                                {item.ttftMs != null ? `${Math.round(item.ttftMs)}ms` : "—"}
                              </div>
                            </div>
                            <div className="min-w-0">
                              <div className="text-[10px] text-slate-400">总耗时</div>
                              <div className="font-mono text-[12px] font-bold text-slate-800 dark:text-slate-100">
                                {Math.round(item.totalMs)}ms
                              </div>
                            </div>
                            <div className="min-w-0">
                              <div className="text-[10px] text-slate-400">吞吐</div>
                              <div className="font-mono text-[11.5px] font-semibold text-slate-700 dark:text-slate-200">
                                {item.tps != null ? `${item.tps.toFixed(1)}/s` : "—"}
                              </div>
                            </div>
                            <div className="min-w-0">
                              <div className="text-[10px] text-slate-400">费用</div>
                              <div className={`truncate font-mono text-[11.5px] font-bold ${isCheapest ? "text-blue-600" : "text-slate-700 dark:text-slate-200"}`}>
                                {formatRunCost(item.estCostCny)}
                              </div>
                            </div>
                          </div>

                          <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px]">
                            <span className="min-w-0 text-slate-400">
                              回显:{" "}
                              <code className={`break-all font-mono font-semibold ${echoDiffers ? "text-amber-700 dark:text-amber-300" : "text-slate-700 dark:text-slate-200"}`}>
                                {item.rawModelEcho || "未回显"}
                              </code>
                            </span>
                            <span className="shrink-0 font-mono text-[10.5px] text-slate-400">
                              tok {item.promptTokens ?? "—"}/{item.completionTokens ?? "—"}
                            </span>
                          </div>

                          <div className="mt-2 min-w-0">
                            {item.ok ? (
                              <div className="relative min-w-0">
                                <pre className="max-h-40 max-w-full overflow-x-auto overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-slate-950 p-2.5 pr-8 font-mono text-[11px] leading-relaxed text-slate-100 sm:max-h-36">
                                  {item.outputPreview || "（HTTP 200 但正文为空）"}
                                </pre>
                                {item.outputPreview && (
                                  <button
                                    type="button"
                                    onClick={() => copyText(item.channelId, item.outputPreview)}
                                    className="absolute top-1.5 right-1.5 rounded bg-slate-800/90 px-1.5 py-1 text-[10px] text-slate-300 hover:text-white sm:py-0.5"
                                    aria-label="复制模型输出"
                                  >
                                    {copiedId === item.channelId ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                                  </button>
                                )}
                              </div>
                            ) : (
                              <div className="max-w-full overflow-x-auto break-words rounded-md bg-rose-50 p-2 font-mono text-[11px] text-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                                {item.error || "上游未返回有效响应"}
                              </div>
                            )}
                          </div>
                        </div>

                        {item.ok && (() => {
                          const matchedDraft =
                            runResult.mode === "byok"
                              ? byokStations.find(
                                  (st) =>
                                    (st.label && item.label && st.label === item.label) ||
                                    (st.baseUrl && item.domain && st.baseUrl.toLowerCase().includes(item.domain.toLowerCase())),
                                )
                              : undefined;
                          return (
                          <div className="mt-2.5 flex items-center gap-1.5 border-t border-slate-100 pt-2 dark:border-slate-800">
                            <button
                              type="button"
                              onClick={() =>
                                appStore.openConfigGenerator({
                                  name: item.label,
                                  baseUrl: matchedDraft?.baseUrl || (item.domain.startsWith("http") ? item.domain : `https://${item.domain}`),
                                  apiKey: matchedDraft?.apiKey || undefined,
                                  model: item.rawModelEcho || runResult.model,
                                  group: sourceContext?.group,
                                })
                              }
                              className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1 rounded-md bg-blue-600 px-2.5 py-1.5 text-[11.5px] font-semibold text-white hover:bg-blue-700 sm:min-h-0 sm:py-1 sm:text-[11px]"
                            >
                              <Terminal className="h-3 w-3" /> 一键配客户端
                            </button>
                            <Link
                              href={buildSetupLinkForResult(item, runResult.model, runResult.mode, matchedDraft?.baseUrl, sourceContext?.group)}
                              className="inline-flex min-h-[36px] items-center justify-center rounded-md border border-slate-200 px-2.5 py-1.5 text-[11.5px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-600 sm:min-h-0 sm:py-1 sm:text-[11px] dark:border-slate-700 dark:text-slate-300"
                            >
                              详细配置 →
                            </Link>
                          </div>
                          );
                        })()}
                      </article>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
