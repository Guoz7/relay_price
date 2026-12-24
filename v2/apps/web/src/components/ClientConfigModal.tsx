import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Code2,
  Copy,
  KeyRound,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { appStore, useAppStore } from "../lib/store";
import {
  buildAllClientConfigs,
  inferPreferredClient,
  normalizeRelayOrigin,
  type PreferredClientId as ClientId,
  type UnifiedClientConfigs,
} from "../lib/clientConfigTemplates";

interface PresetProvider {
  id: string;
  name: string;
  badge: string;
  baseUrl: string;
  siteUrl: string;
  defaultModel: string;
  note: string;
}

const RECOMMENDED_PROVIDERS: PresetProvider[] = [
  {
    id: "agentied",
    name: "Agentied API（官方试运行）",
    badge: "官方试运行 · 1:1 人民币",
    baseUrl: "https://agentied.top",
    siteUrl: "https://agentied.top/",
    defaultModel: "deepseek-v4.1-flash",
    note: "仅保留已跑通的 DeepSeek 按量线路（1:1 人民币），价格以公开报价档案为准。",
  },
];

const CLIENT_TABS: Array<{ id: ClientId; label: string; fileHint: string }> = [
  { id: "claude_code", label: "Claude Code", fileHint: "~/.claude/settings.json" },
  { id: "codex", label: "Codex CLI", fileHint: "~/.codex/config.toml" },
  { id: "cursor", label: "Cursor / Cline", fileHint: "OpenAI Compatible Override" },
  { id: "sdk", label: "Cherry / OpenAI SDK", fileHint: ".env & Node/Python" },
];

const MODEL_PRESETS = [
  "deepseek-v4.1-flash",
  "claude-sonnet-5-5",
  "claude-opus-5-5",
  "gpt-6.2-sol",
  "gpt-6-astra",
  "gemini-4-carbon",
];

const PLACEHOLDER_KEY_RE = /^sk-(?:你的|your|placeholder|demo|example|xxx)/i;

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function isValidHttpsEndpoint(raw: string): boolean {
  const trimmed = (raw || "").trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function isRealApiKey(raw: string): boolean {
  const trimmed = (raw || "").trim();
  if (!trimmed || /[\r\n\0\s]/.test(trimmed)) return false;
  if (PLACEHOLDER_KEY_RE.test(trimmed)) return false;
  return trimmed.length >= 8;
}

function buildClientDeepLinks(params: {
  rawBaseUrl: string;
  origin: string;
  v1Url: string;
  apiKey: string;
  providerName: string;
  model: string;
}): {
  validHttps: boolean;
  hasRealKey: boolean;
  cherryUrl: string | null;
  aionUiUrl: string | null;
} {
  const validHttps =
    isValidHttpsEndpoint(params.rawBaseUrl) &&
    isValidHttpsEndpoint(params.origin) &&
    isValidHttpsEndpoint(params.v1Url);
  const hasRealKey = isRealApiKey(params.apiKey);
  if (!validHttps || !hasRealKey) {
    return { validHttps, hasRealKey, cherryUrl: null, aionUiUrl: null };
  }
  const cleanName = params.providerName.replace(/[\r\n\0]+/g, "").trim() || "Relay API";
  const cleanKey = params.apiKey.trim();
  const cleanModel = params.model.replace(/[\r\n\0]+/g, "").trim();
  const slug = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  const cherryPayload = {
    id: `relay-${slug || "custom"}`,
    baseUrl: params.origin,
    apiKey: cleanKey,
    name: cleanName,
    type: "openai",
  };
  const aionUiPayload = {
    name: cleanName,
    platform: "custom",
    type: "openai",
    baseUrl: params.v1Url,
    apiKey: cleanKey,
    models: cleanModel ? [cleanModel] : [],
  };

  return {
    validHttps: true,
    hasRealKey: true,
    cherryUrl: `cherrystudio://providers/api-keys?v=1&data=${encodeURIComponent(
      encodeUtf8Base64(JSON.stringify(cherryPayload)),
    )}`,
    aionUiUrl: `aionui://provider/add?v=1&data=${encodeURIComponent(
      encodeUtf8Base64(JSON.stringify(aionUiPayload)),
    )}`,
  };
}

async function copyConfigText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.style.cssText = "position:fixed;opacity:0";
  document.body.appendChild(field);
  try {
    field.select();
    return document.execCommand("copy");
  } finally {
    field.remove();
  }
}

// Invalidate late clipboard results on edits, navigation, tab changes and unmount.
export function useConfigCopy(context: unknown, client: string, revision: unknown) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const attempt = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    setCopiedId(null);
    setCopyFailed(false);
    return () => {
      attempt.current += 1;
      window.clearTimeout(timer.current);
    };
  }, [context, client, revision]);

  const copyBlock = async (id: string, text: string) => {
    const current = ++attempt.current;
    window.clearTimeout(timer.current);
    setCopiedId(null);
    setCopyFailed(false);
    const copied = await copyConfigText(text).catch(() => false);
    if (attempt.current !== current) return;
    setCopiedId(copied ? id : null);
    setCopyFailed(!copied);
    timer.current = window.setTimeout(() => {
      setCopiedId(null);
      setCopyFailed(false);
    }, 2400);
  };
  return { copiedId, copyBlock, copyFailed };
}

export function TerminalApplyBlock({ client, configs, title, placeholder, inputs }: {
  client: Exclude<ClientId, "cursor">;
  configs: UnifiedClientConfigs;
  title: string;
  placeholder: boolean;
  inputs: string[];
}) {
  const [windows, setWindows] = useState(() => typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent));
  const command = client === "claude_code"
    ? windows ? configs.claudeApplyPs : configs.claudeApplyBash
    : client === "codex"
      ? windows ? configs.codexApplyPs : configs.codexApplyBash
      : windows ? configs.dotEnvApplyPs : configs.dotEnvApplyBash;
  const { copiedId, copyBlock, copyFailed } = useConfigCopy(configs, client, windows);
  // Shared URLs can prefill inputs, but terminal commands require single-line values.
  if (inputs.some((value) => /[\r\n\0]/.test(value))) {
    return <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">请移除地址、模型或 Key 中的换行符后再生成写入命令。</p>;
  }
  const hint = client === "claude_code"
    ? `写入 ~/.claude/settings.json${windows ? "" : "（需 Node.js）"}`
    : client === "codex"
      ? "替换 ~/.codex/config.toml，Key 仅在当前终端生效"
      : "在项目目录运行，追加到 .env";

  return (
    <section className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-[11.5px] dark:border-slate-800 dark:bg-slate-950/40">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">⚡ {title}（自动备份 .bak）</h3>
        <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800" role="group" aria-label="终端类型">
          {[false, true].map((isWindows) => (
            <button
              key={String(isWindows)} type="button" aria-pressed={windows === isWindows}
              onClick={() => setWindows(isWindows)}
              className={`rounded-md px-2 py-1 font-medium ${windows === isWindows ? "bg-white text-blue-700 shadow-xs dark:bg-slate-900 dark:text-blue-300" : "text-slate-500 dark:text-slate-400"}`}
            >
              {isWindows ? "Windows PowerShell" : "macOS / Linux"}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-slate-600 dark:text-slate-300">{hint}。</p>
        <button type="button" onClick={() => void copyBlock("apply", command)} className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 font-semibold text-white hover:bg-blue-500">
          {copiedId ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {copiedId ? "已复制命令" : "复制写入命令"}
        </button>
      </div>
      <p className="mt-1.5 text-slate-500 dark:text-slate-400" aria-live="polite">
        {copyFailed ? "复制失败，请展开命令手动复制。" : placeholder ? "仅为模板，请先替换占位符再运行。" : "命令含 Key，可能留在终端历史中，请勿分享。"}
      </p>
      <details className="mt-1.5 text-slate-600 dark:text-slate-300">
        <summary className="cursor-pointer">查看命令</summary>
        <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-950 p-2.5 font-mono text-emerald-300">{command}</pre>
      </details>
    </section>
  );
}

export function ClientConfigModal() {
  const { configModalOpen, configModalSite, vault, preferredClient } = useAppStore();
  const [client, setClient] = useState<ClientId>("claude_code");
  const [baseUrl, setBaseUrl] = useState("https://agentied.top");
  const [providerName, setProviderName] = useState("Agentied API");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("deepseek-v4.1-flash");

  // Reset before paint so a retained lazy modal never exposes another site's draft.
  useLayoutEffect(() => {
    setApiKey(configModalOpen ? configModalSite?.apiKey || "" : "");
    const effectiveModel = configModalSite?.rawModel || configModalSite?.model || "deepseek-v4.1-flash";
    setModel(effectiveModel);
    setClient(inferPreferredClient({
      model: effectiveModel,
      protocol: configModalSite?.protocol,
      preferred: configModalSite?.client ?? preferredClient,
    }));
    if (configModalSite?.baseUrl) {
      setBaseUrl(normalizeRelayOrigin(configModalSite.baseUrl));
      setProviderName(
        configModalSite.group
          ? `${configModalSite.name || configModalSite.baseUrl} (${configModalSite.group})`
          : configModalSite.name || configModalSite.baseUrl,
      );
    } else {
      setBaseUrl("https://agentied.top");
      setProviderName("Agentied API");
    }
    // Sample preference only on open/site change: a manual tab switch must not reset this draft.
  }, [configModalOpen, configModalSite]);

  const cleanOrigin = useMemo(() => normalizeRelayOrigin(baseUrl), [baseUrl]);
  const isAgentied = useMemo(() => {
    try {
      return new URL(cleanOrigin).origin === "https://agentied.top";
    } catch {
      return false;
    }
  }, [cleanOrigin]);
  const v1Url = `${cleanOrigin}/v1`;
  const displayKey = apiKey.trim() || "sk-你的API密钥";

  const all = useMemo(() => buildAllClientConfigs({
    origin: cleanOrigin,
    v1Url,
    apiKey: displayKey,
    model,
    providerName,
  }), [cleanOrigin, v1Url, displayKey, model, providerName]);
  const deepLinks = useMemo(
    () =>
      buildClientDeepLinks({
        rawBaseUrl: baseUrl,
        origin: cleanOrigin,
        v1Url,
        apiKey,
        providerName,
        model,
      }),
    [baseUrl, cleanOrigin, v1Url, apiKey, providerName, model],
  );
  const { copiedId, copyBlock, copyFailed } = useConfigCopy(all, client, configModalSite);
  const snippets = useMemo(() => {
    if (client === "claude_code") {
      return {
        primaryLabel: "~/.claude/settings.json（推荐持久化）",
        primary: all.claudeJson,
        secondaryLabel: "终端临时启动（macOS / Linux）",
        secondary: all.claudeBash,
        tertiaryLabel: "PowerShell 临时启动（Windows）",
        tertiary: all.claudePs,
      };
    }
    if (client === "codex") {
      return {
        primaryLabel: "~/.codex/config.toml",
        primary: all.codexToml,
        secondaryLabel: "环境变量启动（macOS / Linux）",
        secondary: all.codexBash,
        tertiaryLabel: "PowerShell 启动（Windows）",
        tertiary: all.codexPs,
      };
    }
    if (client === "cursor") {
      return {
        primaryLabel: "Cursor / Windsurf / Cline 填写参数",
        primary: all.cursorSummary,
        secondaryLabel: "Base URL（一键复制）",
        secondary: v1Url,
        tertiaryLabel: null,
        tertiary: null,
      };
    }
    return {
      primaryLabel: ".env / Cherry Studio / OpenClaw 接口配置",
      primary: all.dotEnv,
      secondaryLabel: "Python OpenAI SDK 最小调用",
      secondary: all.pySdk,
      tertiaryLabel: "Cherry Studio JSON 模板",
      tertiary: all.cherryJson,
    };
  }, [client, all, v1Url]);

  const setupCenterHref = useMemo(() => {
    const params = new URLSearchParams();
    params.set("mode", isAgentied ? "onekey" : "custom");
    if (cleanOrigin) params.set("baseUrl", cleanOrigin);
    if (providerName.trim()) params.set("name", providerName.trim());
    if (model.trim()) {
      params.set("model", model.trim());
      params.set("rawModel", model.trim());
    }
    if (configModalSite?.group) params.set("group", configModalSite.group);
    const clientMap: Record<ClientId, string> = {
      claude_code: "claude_code",
      codex: "codex_cli",
      cursor: "cursor",
      sdk: "openclaw_sdk",
    };
    params.set("client", clientMap[client]);
    return `/setup?${params.toString()}`;
  }, [cleanOrigin, isAgentied, providerName, model, client, configModalSite?.group]);

  if (!configModalOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/55 p-0 sm:items-center sm:p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="客户端一键配置生成器"
      onClick={() => appStore.closeConfigGenerator()}
    >
      <div
        className="relative flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border-t border-slate-200 bg-white shadow-2xl sm:max-h-[90vh] sm:rounded-xl sm:border dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-2.5 sm:gap-3 border-b border-slate-200/80 bg-gradient-to-r from-blue-50/80 via-white to-indigo-50/75 px-4 py-3 sm:px-5 sm:py-4 dark:border-slate-800 dark:from-blue-950/35 dark:via-slate-900 dark:to-indigo-950/30">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-xs">
              <Terminal className="h-4 w-4 sm:h-4.5 sm:w-4.5" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-[15px] sm:text-[15.5px] font-bold text-slate-900 dark:text-white">
                AI 客户端一键配置生成器
              </h2>
              <p className="text-[11.5px] sm:text-[12px] text-slate-500 dark:text-slate-400">
                自动适配 Claude Code / Codex / Cursor / Cherry Studio，纯前端本地生成，Key 绝不上传服务器
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Link
              href={setupCenterHref}
              onClick={() => appStore.closeConfigGenerator()}
              className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-white/90 px-2.5 py-1.5 text-[11.5px] font-semibold text-blue-700 transition hover:border-blue-400 hover:bg-blue-50 dark:border-blue-900 dark:bg-slate-900/90 dark:text-blue-300 dark:hover:bg-blue-950/60"
            >
              完整配置中心 (/setup)
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <button
              type="button"
              onClick={() => appStore.closeConfigGenerator()}
              className="rounded-lg p-2 sm:p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              aria-label="关闭弹窗"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 sm:px-5 sm:py-4 space-y-3.5 sm:space-y-4">
          {/* Quick Provider Presets (Self-Operated First + User's Vault Stations) */}
          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                1. 选择中转站（官方试运行通道或从你的 Vault 一键带入）
              </span>
              {isAgentied && (
                <a
                  href="https://agentied.top/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
                >
                  还没有 Key？前往 Agentied API 注册领取 <ArrowUpRight className="h-3 w-3" />
                </a>
              )}
            </div>
            <div className="grid grid-cols-1 gap-2">
              {RECOMMENDED_PROVIDERS.map((p) => {
                const active = cleanOrigin === normalizeRelayOrigin(p.baseUrl);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setBaseUrl(p.baseUrl);
                      setProviderName(p.name);
                      setModel(p.defaultModel);
                      const matchedVault = vault.find((v) => normalizeRelayOrigin(v.baseUrl || `https://${v.domain}`) === normalizeRelayOrigin(p.baseUrl));
                      setApiKey(matchedVault?.keys?.[0]?.apiKey || matchedVault?.apiKey || "");
                    }}
                    className={`rounded-xl border p-3 text-left transition ${
                      active
                        ? "border-blue-500 bg-blue-50/75 ring-1 ring-blue-500/30 dark:border-blue-500 dark:bg-blue-950/35"
                        : "border-slate-200 bg-slate-50/60 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-bold text-slate-900 dark:text-white">{p.name}</span>
                      <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10.5px] font-semibold text-blue-800 dark:bg-blue-950/70 dark:text-blue-300">
                        {p.badge}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-blue-600 dark:text-blue-400">{p.baseUrl}</div>
                    <p className="mt-1 text-[11px] leading-snug text-slate-500 dark:text-slate-400">{p.note}</p>
                  </button>
                );
              })}
            </div>

            {vault.length > 0 && (() => {
              const selectedVault = vault.find(
                (v) => normalizeRelayOrigin(v.baseUrl || `https://${v.domain}`) === cleanOrigin,
              );
              const multiKeys = (selectedVault?.keys ?? []).filter((k) => k.apiKey?.trim());
              return (
                <div className="mt-2 space-y-1.5">
                  <div className="rp-no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible">
                    <span className="shrink-0 whitespace-nowrap text-[11px] font-medium text-slate-400">从 Vault 带入：</span>
                    {vault.slice(0, 8).map((v) => {
                      const isSel = normalizeRelayOrigin(v.baseUrl || `https://${v.domain}`) === cleanOrigin;
                      return (
                        <button
                          key={v.domain}
                          type="button"
                          onClick={() => {
                            setBaseUrl(v.baseUrl || `https://${v.domain}`);
                            setProviderName(v.name || v.domain);
                            const firstKey = v.keys?.[0]?.apiKey || v.apiKey || "";
                            setApiKey(firstKey);
                            setModel(v.model || "deepseek-v4.1-flash");
                          }}
                          className={`shrink-0 whitespace-nowrap rounded-lg border px-2.5 py-1 sm:px-2 sm:py-0.5 text-[11px] font-medium transition ${
                            isSel
                              ? "border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/50 dark:text-blue-300"
                              : "border-slate-200 bg-white text-slate-700 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                          }`}
                        >
                          {v.name || v.domain}
                          {(v.keys?.length ?? 0) > 1 ? ` (${v.keys!.length} Key)` : ""}
                        </button>
                      );
                    })}
                  </div>
                  {multiKeys.length > 1 && (
                    <div className="rp-no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto pl-1 sm:flex-wrap sm:overflow-visible">
                      <span className="shrink-0 whitespace-nowrap text-[10.5px] font-medium text-slate-400">选择该站 Key：</span>
                      {multiKeys.map((k) => {
                        const activeK = apiKey.trim() === k.apiKey.trim();
                        return (
                          <button
                            key={k.id}
                            type="button"
                            onClick={() => {
                              setApiKey(k.apiKey);
                              if (k.model) setModel(k.model);
                            }}
                            className={`shrink-0 whitespace-nowrap rounded-md border px-2 py-1 sm:py-0.5 text-[10.5px] font-medium transition ${
                              activeK
                                ? "border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-950/60 dark:text-indigo-300"
                                : "border-slate-200 bg-slate-50 text-slate-600 hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                            }`}
                          >
                            {k.label || k.groupName || "默认 Key"}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          {/* Base URL + Model + Optional Local Key */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300">
                中转站 Base URL
              </label>
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => {
                  if (normalizeRelayOrigin(e.target.value) !== cleanOrigin) setApiKey("");
                  setBaseUrl(e.target.value);
                }}
                placeholder="https://agentied.top"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-mono text-[12px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300">
                目标模型 ID
              </label>
              <input
                type="text"
                list="rp-cfg-model-presets"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-mono text-[12px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
              <datalist id="rp-cfg-model-presets">
                {MODEL_PRESETS.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="mb-1 flex items-center gap-1 text-[11.5px] font-semibold text-slate-700 dark:text-slate-300">
                <KeyRound className="h-3 w-3 text-slate-400" />
                API Key（仅本地拼接）
              </label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-...（可留空用占位符）"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-mono text-[12px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            </div>
          </div>

          {/* Client Tabs */}
          <div className="min-w-0">
            <div className="mb-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-300">
              2. 选择客户端并一键复制配置
            </div>
            <div className="rp-no-scrollbar flex flex-nowrap gap-1.5 overflow-x-auto rounded-xl bg-slate-100 p-1 sm:grid sm:grid-cols-4 sm:overflow-visible dark:bg-slate-800/80">
              {CLIENT_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setClient(t.id);
                    appStore.setPreferredClient(t.id);
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-[12px] font-semibold transition sm:px-2 sm:py-1.5 ${
                    client === t.id
                      ? "bg-white text-blue-700 shadow-xs dark:bg-slate-900 dark:text-blue-300"
                      : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Generated Snippets */}
          <div className="space-y-2.5 min-w-0">
            {client === "sdk" && (
              <section
                aria-label="桌面客户端一键导入"
                className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-[11.5px] dark:border-slate-800 dark:bg-slate-950/40"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                      桌面客户端一键导入
                    </h3>
                    {!deepLinks.validHttps ? (
                      <p className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                        仅支持有效的 HTTPS 接口地址拉起导入
                      </p>
                    ) : !deepLinks.hasRealKey ? (
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        在上方填入真实 API Key 后即可一键拉起客户端
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {deepLinks.cherryUrl ? (
                      <a
                        href={deepLinks.cherryUrl}
                        className="inline-flex min-h-[34px] sm:min-h-0 items-center gap-1 whitespace-nowrap rounded-md bg-blue-600 px-2.5 py-1.5 sm:py-1 font-semibold text-white transition-colors hover:bg-blue-500"
                      >
                        <span>一键导入 Cherry Studio</span>
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        disabled
                        className="inline-flex min-h-[34px] sm:min-h-0 cursor-not-allowed items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 py-1.5 sm:py-1 font-semibold text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-500"
                      >
                        <span>一键导入 Cherry Studio</span>
                      </button>
                    )}

                    {deepLinks.aionUiUrl ? (
                      <a
                        href={deepLinks.aionUiUrl}
                        className="inline-flex min-h-[34px] sm:min-h-0 items-center gap-1 whitespace-nowrap rounded-md border border-blue-200 bg-white px-2.5 py-1.5 sm:py-1 font-semibold text-blue-700 transition-colors hover:border-blue-400 hover:bg-blue-50 dark:border-blue-900 dark:bg-slate-900 dark:text-blue-300 dark:hover:bg-blue-950/60"
                      >
                        <span>一键导入 AionUI</span>
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        disabled
                        className="inline-flex min-h-[34px] sm:min-h-0 cursor-not-allowed items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 py-1.5 sm:py-1 font-semibold text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-500"
                      >
                        <span>一键导入 AionUI</span>
                      </button>
                    )}
                  </div>
                </div>
              </section>
            )}
            {client !== "cursor" && (
              <TerminalApplyBlock
                client={client}
                configs={all}
                title="一键终端写入"
                placeholder={!apiKey.trim()}
                inputs={[cleanOrigin, model, displayKey]}
              />
            )}
            {copyFailed && <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">复制失败，请手动选择并复制片段。</p>}
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-950 text-slate-100 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3 sm:px-3.5 py-2 text-[11.5px] text-slate-400">
                <span className="inline-flex min-w-0 items-center gap-1.5 font-mono">
                  <Code2 className="h-3.5 w-3.5 shrink-0 text-blue-400" />
                  <span className="truncate">{snippets.primaryLabel}</span>
                </span>
                <button
                  type="button"
                  onClick={() => copyBlock("primary", snippets.primary)}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-blue-600 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-blue-500"
                >
                  {copiedId === "primary" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedId === "primary" ? "已复制" : "一键复制"}
                </button>
              </div>
              <pre className="max-w-full overflow-x-auto p-3 sm:p-3.5 font-mono text-[12px] leading-relaxed text-emerald-300">
                {snippets.primary}
              </pre>
            </div>

            {snippets.secondary && (
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-900 text-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3 sm:px-3.5 py-1.5 text-[11.5px] text-slate-400">
                  <span className="min-w-0 truncate">{snippets.secondaryLabel}</span>
                  <button
                    type="button"
                    onClick={() => copyBlock("secondary", snippets.secondary!)}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-700 px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:border-blue-400 hover:text-white"
                  >
                    {copiedId === "secondary" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {copiedId === "secondary" ? "已复制" : "复制"}
                  </button>
                </div>
                <pre className="max-w-full overflow-x-auto p-3 font-mono text-[11.5px] leading-relaxed text-sky-200">
                  {snippets.secondary}
                </pre>
              </div>
            )}

            {snippets.tertiary && (
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-900 text-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3 sm:px-3.5 py-1.5 text-[11.5px] text-slate-400">
                  <span className="min-w-0 truncate">{snippets.tertiaryLabel}</span>
                  <button
                    type="button"
                    onClick={() => copyBlock("tertiary", snippets.tertiary!)}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-700 px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:border-blue-400 hover:text-white"
                  >
                    {copiedId === "tertiary" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {copiedId === "tertiary" ? "已复制" : "复制"}
                  </button>
                </div>
                <pre className="max-w-full overflow-x-auto p-3 font-mono text-[11.5px] leading-relaxed text-amber-200">
                  {snippets.tertiary}
                </pre>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-100 pt-3 text-[11.5px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
              零知识本地生成 · 不会向任何服务器发送您填写的 API Key
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={setupCenterHref}
                onClick={() => appStore.closeConfigGenerator()}
                className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white shadow-xs transition hover:bg-blue-500"
              >
                打开完整 10 秒配置中心 (/setup)
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <a
                href="https://agentied.top/"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
              >
                <Sparkles className="h-3 w-3" />
                前往 Agentied API 获取稳定 Key ↗
              </a>
            </div>
          </div>
          <div className="pb-safe sm:hidden" />
        </div>
      </div>
    </div>
  );
}
