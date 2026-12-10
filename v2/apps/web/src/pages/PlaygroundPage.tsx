import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "wouter";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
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
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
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
import { useAppStore } from "../lib/store";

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
): string {
  const qs = new URLSearchParams();
  if (res.isSelfOperated) {
    qs.set("mode", "onekey");
  } else {
    qs.set("mode", "custom");
  }
  if (res.domain && !res.domain.includes(" ")) {
    qs.set("baseUrl", res.domain.startsWith("http") ? res.domain : `https://${res.domain}`);
  }
  if (res.label) qs.set("name", res.label);
  qs.set("model", requestedModel);
  if (res.rawModelEcho) {
    qs.set("rawModel", res.rawModelEcho);
  } else if (mode === "platform_pool") {
    qs.set("rawModel", requestedModel);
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

  const [activeTab, setActiveTab] = useState<PlaygroundTab>("platform");
  const [selectedModel, setSelectedModel] = useState<string>("deepseek-v3.2");
  const [templateId, setTemplateId] = useState<PlaygroundTemplateId>("code_debug");
  const [snippet, setSnippet] = useState<string>(FALLBACK_TEMPLATES[0]!.defaultSnippet);
  const [snippetTouched, setSnippetTouched] = useState(false);

  const [selectedChannelIds, setSelectedChannelIds] = useState<string[]>([]);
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

  // Sync URL query params (?model=, ?mode=byok, ?baseUrl=, ?name=, ?rawModel=)
  useEffect(() => {
    const qs = new URLSearchParams(searchStr);
    const qModel = qs.get("model")?.trim();
    const qMode = qs.get("mode")?.trim() || qs.get("tab")?.trim();
    const qBaseUrl = qs.get("baseUrl")?.trim();
    const qName = qs.get("name")?.trim();
    const qRawModel = qs.get("rawModel")?.trim();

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
      setActiveTab("byok");
    }

    if (qBaseUrl || qName || qRawModel) {
      setByokStations((prev) => {
        const first = prev[0] ?? makeDraftStation(0, qRawModel || qModel || "deepseek-v3.2");
        const updated: ByokStationDraft = {
          ...first,
          baseUrl: qBaseUrl ? normalizeUrlInput(qBaseUrl) : first.baseUrl,
          label: qName || first.label,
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
    <div className="mx-auto max-w-6xl space-y-6 pb-12">
      {/* Hero Banner */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-xs sm:p-7 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-[12px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                <Zap className="h-3.5 w-3.5" />
                L1 站内免注册多渠道实测沙盒
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                100% 永久免费 · 无需注册登录 · 真实请求绝不模拟造假
              </span>
            </div>
            <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px] dark:text-white">
              充值前先实测：多渠道同屏跑 TTFT、吞吐、实测费用与原始模型回显
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              告别“先充 ¥10 才发现慢、改名或降智”的试错恐惧：支持使用平台每日限额免注册白嫖实测，也支持直接带入自己手里的 1–3 把第三方 Key 零存储并行横向对比。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/setup?model=${encodeURIComponent(selectedModel)}`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Terminal className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              10 秒配置中心
            </Link>
            <Link
              href="/one-key"
              className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100/70 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300"
            >
              <Sparkles className="h-3.5 w-3.5" />
              免逐站注册 · One-Key
            </Link>
          </div>
        </div>

        {/* Budget & Anti-Abuse Transparency Strip */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/80 px-4 py-2.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300 tnum">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
              <Coins className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              每日预算上限 ¥{dailyCapCny}/通道 · 每 IP 每小时限 {hourlyLimit} 次防刷
            </span>
            <span className="inline-flex items-center gap-1 text-[11.5px] text-slate-500 dark:text-slate-400">
              <Clock className="h-3.5 w-3.5" />
              单次固定上限 256 输出 tokens · 18 秒超时保护
            </span>
          </div>
          <div className="flex items-center gap-2">
            {configQ.isLoading ? (
              <span className="inline-flex items-center gap-1 text-[11.5px] text-slate-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> 同步通道状态…
              </span>
            ) : liveReady ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100/85 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                免费沙盒通道在线（{readyChannelList.filter((c) => c.remainingBudgetCny > 0).length}/{channels.length} 就绪）
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100/90 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                {allChannelsDepleted ? "今日免费预算已用尽" : "平台体验密钥待绑定 · BYOK 现已就绪"}
              </span>
            )}
            <button
              type="button"
              onClick={() => void configQ.refetch()}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              title="刷新沙盒通道状态"
              aria-label="刷新沙盒通道状态"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${configQ.isFetching ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
      </section>

      {/* Mode Switcher Tabs + Execution Workspace */}
      <section className="rounded-2xl border border-slate-200/85 bg-white p-5 shadow-xs sm:p-6 dark:border-slate-800 dark:bg-slate-900">
        {/* Two Clean Execution Mode Tabs */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => {
              setActiveTab("platform");
              setRunError(null);
            }}
            className={`flex items-start gap-3 rounded-xl border p-4 text-left transition-all ${
              activeTab === "platform"
                ? "border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/25 dark:border-blue-500 dark:bg-blue-950/35"
                : "border-slate-200 bg-slate-50/50 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/40"
            }`}
          >
            <span
              className={`mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                activeTab === "platform"
                  ? "bg-blue-600 text-white shadow-xs"
                  : "bg-slate-200/80 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              <Zap className="h-4.5 w-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  平台限额免费沙盒
                </span>
                <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:bg-blue-900/60 dark:text-blue-300">
                  免注册 · 不花自己一分钱
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                使用平台公开预算池直连多渠道真实 API，一键测首字延迟、生成速率与返回模型名。
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("byok");
              setRunError(null);
            }}
            className={`flex items-start gap-3 rounded-xl border p-4 text-left transition-all ${
              activeTab === "byok"
                ? "border-emerald-500 bg-emerald-50/70 ring-1 ring-emerald-500/25 dark:border-emerald-500 dark:bg-emerald-950/35"
                : "border-slate-200 bg-slate-50/50 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/40"
            }`}
          >
            <span
              className={`mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                activeTab === "byok"
                  ? "bg-emerald-600 text-white shadow-xs"
                  : "bg-slate-200/80 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              <KeyRound className="h-4.5 w-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  自带 Key 即时横向对比
                </span>
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-300">
                  零存储 · 任意 1–3 家中转站
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                同时粘贴 1–3 家任意中转站 Base URL 与 Key，同题并发实测谁更快、谁真回显、谁更省。
              </p>
            </div>
          </button>
        </div>

        {/* Shared Step 1: Flagship Model Selector (Platform Tab) + Template & Snippet */}
        {activeTab === "platform" ? (
          <form onSubmit={handleRunPlatform} className="mt-5 space-y-5">
            {/* Honest Unconfigured or Budget-Depleted State Banner (NEVER fake simulated outputs!) */}
            {!configQ.isLoading && config && !liveReady && (
              <div className="rounded-2xl border border-amber-300/90 bg-amber-50/85 p-4 sm:p-5 dark:border-amber-800/80 dark:bg-amber-950/35">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex items-start gap-3 max-w-2xl">
                    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div>
                      <h2 className="text-sm font-bold text-amber-950 dark:text-amber-100">
                        {allChannelsDepleted
                          ? "今日平台免费体验通道预算已全部用完"
                          : "平台限额体验密钥待绑定上线中"}
                      </h2>
                      <p className="mt-1 text-xs leading-relaxed text-amber-900/90 dark:text-amber-200/90">
                        {allChannelsDepleted
                          ? `平台全部体验通道今日 ¥${dailyCapCny}/通道预算均已耗尽（UTC 次日 00:00 自动重置）。RelayPrice 坚守真实数据底线，绝不伪造模拟模型输出；您现在即可切换「自带 Key 即时横向对比」用自己的任意中转站 Key 立即测速。`
                          : "当前环境的平台限额体验池密钥尚未完成绑定上线。RelayPrice 严禁伪造或模拟任何 AI 输出结果；您可以立即切换至右侧「自带 Key 即时横向实测（零存储）」，并行实测任意 1–3 家中转站的真实 TTFT、吞吐与模型回显。"}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab("byok");
                      setRunError(null);
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-amber-700"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    一键切换 → 自带 Key 即时横向实测
                  </button>
                </div>
              </div>
            )}

            {configQ.isError && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50/75 px-4 py-3 text-xs text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/35 dark:text-rose-200">
                <span className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  暂时未能拉取沙盒通道配置（{configQ.error instanceof Error ? configQ.error.message : "网络异常"}）。您仍可尝试刷新或直接切换自带 Key 模式。
                </span>
                <button
                  type="button"
                  onClick={() => void configQ.refetch()}
                  className="rounded-lg border border-rose-300 bg-white px-2.5 py-1 font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300"
                >
                  重新加载
                </button>
              </div>
            )}

            {/* 1. Flagship Model Picker */}
            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                  1. 选择旗舰对比模型
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  当前已选：{selectedModel}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {models.map((m) => {
                  const active = selectedModel === m.slug;
                  return (
                    <button
                      key={m.slug}
                      type="button"
                      onClick={() => handleSelectModel(m.slug)}
                      className={`rounded-xl border p-3 text-left transition-all ${
                        active
                          ? "border-blue-500 bg-blue-50/75 shadow-2xs dark:border-blue-500 dark:bg-blue-950/40"
                          : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/40"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900 dark:text-white">
                          {m.displayName}
                        </span>
                        <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {m.slug}
                        </code>
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                        {m.note}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. Configured Platform Channels Status */}
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                  2. 平台免费体验通道实时状态（可选 1–3 条并行对比）
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  全部通道按统一标准计时，自营与第三方同屏公开
                </span>
              </div>

              {channels.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-4 py-4 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-950/40 dark:text-slate-400">
                  {configQ.isLoading
                    ? "正在读取已绑定的平台免费沙盒通道与剩余预算…"
                    : "当前尚未绑定平台限额体验通道密钥。绑定后此处将实时显示各通道当日剩余预算、支持模型与自营/第三方标识。"}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {channels.map((ch) => {
                    const checked = selectedChannelIds.includes(ch.id);
                    const supportsModel = ch.models.length === 0 || ch.models.includes(selectedModel);
                    const budgetPct =
                      ch.dailyBudgetCny > 0
                        ? Math.max(0, Math.min(100, Math.round((ch.remainingBudgetCny / ch.dailyBudgetCny) * 100)))
                        : 0;
                    const depleted = ch.ready && ch.remainingBudgetCny <= 0;
                    const selectable = ch.ready && !depleted && supportsModel;
                    return (
                      <label
                        key={ch.id}
                        className={`flex flex-col justify-between rounded-xl border p-3.5 transition-all ${
                          !selectable
                            ? "cursor-not-allowed border-slate-200/80 bg-slate-50/70 opacity-70 dark:border-slate-800 dark:bg-slate-950/35"
                            : checked
                              ? "cursor-pointer border-blue-500 bg-blue-50/60 dark:border-blue-500 dark:bg-blue-950/30"
                              : "cursor-pointer border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
                        }`}
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked && selectable}
                                disabled={!selectable}
                                onChange={() => togglePlatformChannel(ch.id)}
                                className="h-3.5 w-3.5 rounded accent-blue-600"
                              />
                              <span className="truncate text-xs font-bold text-slate-900 dark:text-white">
                                {ch.label}
                              </span>
                            </div>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                ch.ready && !depleted
                                  ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                  : "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                              }`}
                            >
                              {depleted ? "今日预算用尽" : ch.ready ? "在线就绪" : "待绑定密钥"}
                            </span>
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-5.5 text-[11px]">
                            <code className="font-mono text-slate-500 dark:text-slate-400">
                              {ch.domain}
                            </code>
                            {ch.isSelfOperated && (
                              <span className="rounded bg-blue-100 px-1.5 py-0.5 font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                                平台自营
                              </span>
                            )}
                            {ch.badge && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                {ch.badge}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="mt-3 pl-5.5 tnum">
                          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                            <span>今日剩余预算</span>
                            <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                              ¥{ch.remainingBudgetCny.toFixed(2)} / ¥{ch.dailyBudgetCny.toFixed(2)}
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-800">
                            <div
                              className={`h-full rounded-full transition-all ${
                                budgetPct > 25 ? "bg-emerald-500" : "bg-amber-500"
                              }`}
                              style={{ width: `${budgetPct}%` }}
                            />
                          </div>
                          {!supportsModel && (
                            <div className="mt-1 text-[10.5px] text-amber-700 dark:text-amber-300">
                              该通道未开放当前模型 {selectedModel}
                            </div>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 3. Anti-Abuse Fixed Task Template + Editable Snippet */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                  3. 选择防刷固定评测模板并编辑测试片段（≤ {maxSnippetChars} 字）
                </span>
                <button
                  type="button"
                  onClick={handleResetSnippet}
                  className="inline-flex items-center gap-1 text-[11.5px] font-medium text-slate-500 hover:text-blue-600 dark:text-slate-400"
                >
                  <RotateCcw className="h-3 w-3" /> 恢复模板默认片段
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {templates.map((tpl) => {
                  const Icon = TEMPLATE_ICON_MAP[tpl.id] ?? Code2;
                  const active = templateId === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => handleSelectTemplate(tpl.id)}
                      className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition-all ${
                        active
                          ? "border-blue-500 bg-blue-50/70 dark:border-blue-500 dark:bg-blue-950/35"
                          : "border-slate-200 bg-slate-50/50 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/40"
                      }`}
                    >
                      <Icon
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          active ? "text-blue-600 dark:text-blue-400" : "text-slate-400"
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 dark:text-white">
                          {tpl.label}
                        </div>
                        <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                          {tpl.description}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div>
                <textarea
                  rows={4}
                  maxLength={maxSnippetChars}
                  value={snippet}
                  onChange={(e) => {
                    setSnippet(e.target.value);
                    setSnippetTouched(true);
                  }}
                  placeholder="输入要测试的简短代码、技术段落或待提取文本（4–600 字）…"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 font-mono text-xs leading-relaxed text-slate-900 outline-none focus:border-blue-500 focus:bg-white dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 tnum">
                  <span>后端自动拼接防刷指令与 max_tokens=256，防止沙盒被刷作免费通用聊天接口</span>
                  <span
                    className={
                      snippet.length > maxSnippetChars - 40
                        ? "font-semibold text-amber-600 dark:text-amber-400"
                        : ""
                    }
                  >
                    {snippet.length} / {maxSnippetChars} 字
                  </span>
                </div>
              </div>
            </div>

            {/* 4. Cloudflare Turnstile Widget (when required by backend config) */}
            {config?.turnstileRequired && config.turnstileSitekey && (
              <div className="max-w-md">
                <PlaygroundTurnstile
                  sitekey={config.turnstileSitekey}
                  resetNonce={turnstileResetNonce}
                  onToken={setTurnstileToken}
                />
              </div>
            )}

            {/* Submit Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4 dark:border-slate-800">
              <div className="text-[11.5px] text-slate-500 dark:text-slate-400">
                免注册 · 不扣你的钱 · 真实边缘并发测速
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                {!liveReady && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab("byok");
                      setRunError(null);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    改用自带 Key 立即对比
                  </button>
                )}
                <button
                  type="submit"
                  disabled={
                    running ||
                    !liveReady ||
                    selectedChannelIds.length === 0 ||
                    (Boolean(config?.turnstileRequired) && !turnstileToken)
                  }
                  className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-55"
                >
                  {running ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  {running
                    ? "正在并行请求多渠道真实接口…"
                    : !liveReady
                      ? "平台体验密钥待绑定上线中"
                      : `发起免注册并行实测（${selectedChannelIds.length} 通道）`}
                </button>
              </div>
            </div>
          </form>
        ) : (
          /* TAB 2: BYOK Zero-Storage Parallel Multi-Station Comparison */
          <form onSubmit={handleRunByok} className="mt-5 space-y-5">
            {/* Explicit Zero-Storage Guarantee Banner */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200/85 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-950 dark:border-emerald-900/70 dark:bg-emerald-950/35 dark:text-emerald-100">
              <div className="flex items-start gap-2">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>
                  <strong className="font-semibold">零存储安全承诺：</strong>
                  密钥仅用于本次实时转发测速，绝不写入数据库或日志；边缘代理内置 SSRF 防护，仅允许请求公网 HTTPS 中转站。
                </span>
              </div>
              <span className="rounded-full bg-white/85 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-slate-900 dark:text-emerald-300">
                支持 1–3 家并行 PK · 不限小时次数
              </span>
            </div>

            {/* Station Cards (1-3 stations) */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                  1. 填写待对比的 1–3 家中转站（同一题目并行测速）
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {byokStations.length < 3 && (
                    <button
                      type="button"
                      onClick={addByokStation}
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/80 px-2.5 py-1 text-[11.5px] font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-300"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      添加对比站点（{byokStations.length}/3）
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {byokStations.map((st, idx) => (
                  <div
                    key={st.uid}
                    className="rounded-2xl border border-slate-200/90 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-950/45"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-slate-200/75 pb-2.5 dark:border-slate-800">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-slate-900 font-mono text-[11px] font-bold text-white dark:bg-slate-100 dark:text-slate-900">
                          {idx + 1}
                        </span>
                        <input
                          type="text"
                          maxLength={40}
                          value={st.label}
                          onChange={(e) => updateByokStation(st.uid, { label: e.target.value })}
                          placeholder={`站点 ${idx + 1} 名称`}
                          className="w-36 rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-xs font-bold text-slate-900 outline-none hover:border-slate-300 focus:border-blue-500 focus:bg-white dark:text-white dark:focus:bg-slate-900"
                        />
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            applyPresetToSlot(st.uid, {
                              label: "Agentied API",
                              baseUrl: "https://agentied.top",
                              modelName: selectedModel,
                            })
                          }
                          className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-slate-600 hover:border-blue-400 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                        >
                          填 Agentied
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            applyPresetToSlot(st.uid, {
                              label: "Odys API",
                              baseUrl: "https://api.odys.work",
                              modelName: selectedModel,
                            })
                          }
                          className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-slate-600 hover:border-blue-400 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                        >
                          填 Odys
                        </button>
                        {byokStations.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removeByokStation(st.uid)}
                            className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60"
                            title="移除该通道"
                            aria-label="移除该通道"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Optional quick-fill from user's local Vault */}
                    {vault.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1">
                        <span className="text-[10.5px] text-slate-400">本机 Vault 带入：</span>
                        {vault.slice(0, 4).map((v) => (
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
                            className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10.5px] text-slate-600 hover:border-blue-400 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                          >
                            {v.name || v.domain}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="mt-3 space-y-2.5">
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                          接口地址 Base URL
                        </label>
                        <input
                          type="text"
                          value={st.baseUrl}
                          onChange={(e) => updateByokStation(st.uid, { baseUrl: e.target.value })}
                          placeholder="https://example-relay.com（自动兼容带或不带 /v1）"
                          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                          API Key（仅本次内存转发，不落盘）
                        </label>
                        <div className="relative">
                          <input
                            type={st.showKey ? "text" : "password"}
                            value={st.apiKey}
                            onChange={(e) => updateByokStation(st.uid, { apiKey: e.target.value })}
                            placeholder="sk-..."
                            autoComplete="off"
                            className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pr-9 pl-3 font-mono text-xs text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          />
                          <button
                            type="button"
                            onClick={() => updateByokStation(st.uid, { showKey: !st.showKey })}
                            className="absolute top-1/2 right-2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                            aria-label={st.showKey ? "隐藏 Key" : "显示 Key"}
                          >
                            {st.showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                            调用模型名（填该站实际模型 ID）
                          </label>
                          <input
                            type="text"
                            list="rp-pg-byok-models"
                            value={st.modelName}
                            onChange={(e) => updateByokStation(st.uid, { modelName: e.target.value })}
                            placeholder="如 deepseek-v3.2"
                            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                            协议类型
                          </label>
                          <select
                            value={st.protocol}
                            onChange={(e) =>
                              updateByokStation(st.uid, {
                                protocol: e.target.value as "openai" | "anthropic",
                              })
                            }
                            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          >
                            <option value="openai">OpenAI 兼容 (/v1/chat/completions)</option>
                            <option value="anthropic">Anthropic 原生 (/v1/messages)</option>
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label className="mb-1 block text-[11px] text-slate-500 dark:text-slate-400">
                            输入单价 ¥/百万 tok（可选，算单次费）
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={5000}
                            step="any"
                            value={st.inputCnyPerM}
                            onChange={(e) =>
                              updateByokStation(st.uid, { inputCnyPerM: e.target.value })
                            }
                            placeholder="如 1.2"
                            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] text-slate-500 dark:text-slate-400">
                            输出单价 ¥/百万 tok（可选）
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={5000}
                            step="any"
                            value={st.outputCnyPerM}
                            onChange={(e) =>
                              updateByokStation(st.uid, { outputCnyPerM: e.target.value })
                            }
                            placeholder="如 4.8"
                            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          />
                        </div>
                      </div>
                    </div>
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
            </div>

            {/* 2. Shared Template + Snippet for BYOK */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                  2. 选择统一对比题与输入片段（≤ {maxSnippetChars} 字，多站完全同题并发）
                </span>
                <button
                  type="button"
                  onClick={handleResetSnippet}
                  className="inline-flex items-center gap-1 text-[11.5px] font-medium text-slate-500 hover:text-blue-600 dark:text-slate-400"
                >
                  <RotateCcw className="h-3 w-3" /> 恢复示例片段
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {templates.map((tpl) => {
                  const Icon = TEMPLATE_ICON_MAP[tpl.id] ?? Code2;
                  const active = templateId === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => handleSelectTemplate(tpl.id)}
                      className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition-all ${
                        active
                          ? "border-emerald-500 bg-emerald-50/70 dark:border-emerald-500 dark:bg-emerald-950/35"
                          : "border-slate-200 bg-slate-50/50 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/40"
                      }`}
                    >
                      <Icon
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          active ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 dark:text-white">
                          {tpl.label}
                        </div>
                        <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                          {tpl.description}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
              <div>
                <textarea
                  rows={3}
                  maxLength={maxSnippetChars}
                  value={snippet}
                  onChange={(e) => {
                    setSnippet(e.target.value);
                    setSnippetTouched(true);
                  }}
                  placeholder="输入要让各中转站同时回答的短片段（4–600 字）…"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 font-mono text-xs leading-relaxed text-slate-900 outline-none focus:border-emerald-500 focus:bg-white dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 tnum">
                  <span>只填 1 家也可单站测速；填 2–3 家自动高亮最快首字与单次最省</span>
                  <span>
                    {snippet.length} / {maxSnippetChars} 字
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4 dark:border-slate-800">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] text-emerald-700 dark:text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                密钥仅用于本次实时转发测速，绝不写入数据库或日志
              </span>
              <button
                type="submit"
                disabled={running}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-55"
              >
                {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                {running ? "正在并发实测全部站点…" : "一键并行横向实测"}
              </button>
            </div>
          </form>
        )}

        {/* Error Feedback Box */}
        {runError && (
          <div className="mt-4 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50/80 px-4 py-3 text-xs text-rose-900 dark:border-rose-900/70 dark:bg-rose-950/35 dark:text-rose-200">
            <div className="flex items-start gap-2">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <div>
                <div className="font-bold">
                  实测未执行{runError.status > 0 ? `（HTTP ${runError.status}）` : ""}
                </div>
                <p className="mt-0.5 leading-relaxed">{runError.message}</p>
              </div>
            </div>
            {(runError.status === 503 || runError.status === 429) && activeTab === "platform" && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab("byok");
                  setRunError(null);
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-rose-700"
              >
                切换自带 Key 横向对比 →
              </button>
            )}
          </div>
        )}
      </section>

      {/* Side-by-Side Live Comparison Result Cards */}
      {runResult && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-white">
                <Activity className="h-4.5 w-4.5 text-blue-600 dark:text-blue-400" />
                实时并行实测对比结果（{runResult.results.length} 条通道）
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 tnum">
                模式：{runResult.mode === "platform_pool" ? "平台限额免费沙盒" : "自带 Key 零存储并发"} ·
                请求模型：<code className="font-mono font-semibold text-slate-700 dark:text-slate-200">{runResult.model}</code> ·
                测速时间：{new Date(runResult.testedAt).toLocaleTimeString("zh-CN")}
                {runResult.hourlyRemaining != null && (
                  <> · 本小时免费剩余次数：{runResult.hourlyRemaining} 次</>
                )}
              </p>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              <Gauge className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              全真实回执 · 无模拟填充
            </span>
          </div>

          <div
            className={`grid grid-cols-1 gap-4 ${
              runResult.results.length === 1
                ? "max-w-2xl"
                : runResult.results.length === 2
                  ? "md:grid-cols-2"
                  : "md:grid-cols-2 lg:grid-cols-3"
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
                  className={`flex flex-col justify-between rounded-2xl border bg-white p-5 shadow-xs dark:bg-slate-900 ${
                    !item.ok
                      ? "border-rose-200/90 dark:border-rose-900/70"
                      : isFastest || isCheapest
                        ? "border-emerald-300/90 ring-1 ring-emerald-400/25 dark:border-emerald-800"
                        : "border-slate-200/90 dark:border-slate-800"
                  }`}
                >
                  <div>
                    {/* Card Header */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="truncate text-sm font-bold text-slate-900 dark:text-white">
                            {item.label}
                          </h3>
                          {item.isSelfOperated && (
                            <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                              平台自营
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {item.domain}
                        </div>
                      </div>

                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold tnum ${
                          item.ok
                            ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900"
                            : "bg-rose-50 text-rose-700 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900"
                        }`}
                      >
                        {item.ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5" />
                        )}
                        {item.ok ? `${item.httpStatus || 200} 成功` : `${item.httpStatus || "超时"} 失败`}
                      </span>
                    </div>

                    {/* Winner Highlights */}
                    {(isFastest || isCheapest) && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {isFastest && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100/90 px-2 py-0.5 text-[10.5px] font-bold text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
                            <Trophy className="h-3 w-3" /> 首字最快 TTFT
                          </span>
                        )}
                        {isCheapest && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-blue-100/90 px-2 py-0.5 text-[10.5px] font-bold text-blue-800 dark:bg-blue-900/60 dark:text-blue-200">
                            <Coins className="h-3 w-3" /> 单次费用最低
                          </span>
                        )}
                      </div>
                    )}

                    {/* Telemetry Metrics Grid */}
                    <div className="mt-3.5 grid grid-cols-2 gap-2 rounded-xl border border-slate-100 bg-slate-50/80 p-3 tnum dark:border-slate-800 dark:bg-slate-950/60">
                      <div>
                        <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                          TTFT 首字延迟
                        </div>
                        <div
                          className={`mt-0.5 font-mono text-sm font-bold ${
                            isFastest
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-slate-900 dark:text-white"
                          }`}
                        >
                          {item.ttftMs != null ? `${Math.round(item.ttftMs)} ms` : "—"}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                          总耗时
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-bold text-slate-900 dark:text-white">
                          {Math.round(item.totalMs)} ms
                        </div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                          输出吞吐
                        </div>
                        <div className="mt-0.5 font-mono text-xs font-bold text-slate-800 dark:text-slate-100">
                          {item.tps != null ? `${item.tps.toFixed(1)} tok/s` : "—"}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                          实测单次费用
                        </div>
                        <div
                          className={`mt-0.5 font-mono text-xs font-bold ${
                            isCheapest
                              ? "text-blue-600 dark:text-blue-400"
                              : "text-slate-800 dark:text-slate-100"
                          }`}
                        >
                          {formatRunCost(item.estCostCny)}
                        </div>
                      </div>
                      <div className="col-span-2 flex items-center justify-between border-t border-slate-200/75 pt-2 text-[11px] dark:border-slate-800">
                        <span className="text-slate-500 dark:text-slate-400">输入 / 输出 Tokens</span>
                        <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                          {item.promptTokens ?? "—"} / {item.completionTokens ?? "—"}
                        </span>
                      </div>
                    </div>

                    {/* Raw Model Echo */}
                    <div className="mt-3 rounded-xl border border-slate-200/80 bg-white px-3 py-2 text-[11.5px] dark:border-slate-800 dark:bg-slate-950/40">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">返回原始模型名</span>
                        {item.rawModelEcho ? (
                          <code
                            className={`max-w-[200px] truncate rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold ${
                              echoDiffers
                                ? "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                                : "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200"
                            }`}
                            title={item.rawModelEcho}
                          >
                            {item.rawModelEcho}
                          </code>
                        ) : (
                          <span className="text-slate-400">未回显</span>
                        )}
                      </div>
                      {echoDiffers && (
                        <p className="mt-1 text-[10.5px] text-amber-700 dark:text-amber-300">
                          注：回显名与请求名不同，可能是厂商版本号或渠道别名映射，请结合下方输出内容核对。
                        </p>
                      )}
                    </div>

                    {/* Real Output Preview or Error */}
                    <div className="mt-3">
                      <div className="mb-1 flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-slate-600 dark:text-slate-300">
                          {item.ok ? "真实输出预览" : "原始报错信息"}
                        </span>
                        {item.ok && item.outputPreview && (
                          <button
                            type="button"
                            onClick={() => copyText(item.channelId, item.outputPreview)}
                            className="inline-flex items-center gap-1 text-slate-400 hover:text-blue-600"
                          >
                            {copiedId === item.channelId ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-600" /> 已复制
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" /> 复制输出
                              </>
                            )}
                          </button>
                        )}
                      </div>
                      {item.ok ? (
                        <pre className="max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-slate-200/80 bg-slate-950 p-3 font-mono text-[11.5px] leading-relaxed text-slate-100 dark:border-slate-800">
                          {item.outputPreview || "（接口返回 HTTP 200 但正文为空，请检查模型参数或渠道日志）"}
                        </pre>
                      ) : (
                        <div className="rounded-xl border border-rose-200 bg-rose-50/75 p-3 font-mono text-[11.5px] leading-relaxed break-words text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/35 dark:text-rose-200">
                          {item.error || "上游接口未返回有效响应"}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Card Footer Action */}
                  {item.ok && (
                    <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
                      <Link
                        href={buildSetupLinkForResult(item, runResult.model, runResult.mode)}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:border-blue-500 dark:hover:text-blue-300"
                      >
                        <Terminal className="h-3.5 w-3.5" />
                        带该通道参数去 10 秒配置客户端 →
                      </Link>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Equal-Weight Dual Exits (Opus Module 4 Fairness Rule) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Scale className="h-4.5 w-4.5 text-slate-700 dark:text-slate-200" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              测完怎么用？两条同等权重出口任你挑（零阻拦 · 不强绑）
            </h2>
          </div>
          <Link
            href="/governance"
            className="text-xs font-medium text-slate-500 hover:text-blue-600 dark:text-slate-400"
          >
            查看中立宪章与权重对等承诺 →
          </Link>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* Exit A: Third-party self-purchase (strictly equal weight) */}
          <div className="flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <div>
              <div className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                出口 A · 自由自购（零阻拦）
              </div>
              <h3 className="mt-2.5 text-base font-bold text-slate-900 dark:text-white">
                零阻拦去第三方官网自购，拿走全套免费实测与配置
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                全市场 200+ 站点报价、30 天探活、模型级实测与 10 秒配置中心永久免费。看中任何一家第三方站，直接去对方官网买 Key，回站里 10 秒复制到 Claude Code / Cursor / Cherry Studio 立刻跑通。
              </p>
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t border-slate-100 pt-4 dark:border-slate-800">
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
              >
                去全市场比价选站 <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <Link
                href={`/setup?mode=custom&model=${encodeURIComponent(selectedModel)}`}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Terminal className="h-3.5 w-3.5" />
                10 秒配置第三方站
              </Link>
            </div>
          </div>

          {/* Exit B: RelayPrice One-Key (strictly equal weight) */}
          <div className="flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <div>
              <div className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                出口 B · 省心免折腾（透明直算）
              </div>
              <h3 className="mt-2.5 text-base font-bold text-slate-900 dark:text-white">
                免逐站注册折腾 → RelayPrice One-Key
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                不想一家家注册、各压 ¥10 余额、来回切 Key？底层复用 Agentied 1:1 人民币透明底座与 Odys 高稳备线，一把 Key 覆盖 DeepSeek / GPT Pro / Claude / 图片视频，明示一口价无隐藏倍率。
              </p>
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t border-slate-100 pt-4 dark:border-slate-800">
              <Link
                href="/one-key"
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-700"
              >
                了解 RelayPrice One-Key <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <Link
                href={`/setup?mode=onekey&model=${encodeURIComponent(selectedModel)}`}
                className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300"
              >
                <Terminal className="h-3.5 w-3.5" />
                10 秒配置 One-Key
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
