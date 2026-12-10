import { useEffect, useMemo, useState } from "react";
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

type ClientId = "claude_code" | "codex" | "cursor" | "sdk";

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
    name: "Agentied API（官方主力推荐）",
    badge: "自营高稳 · 1:1 人民币",
    baseUrl: "https://agentied.top",
    siteUrl: "https://agentied.top/",
    defaultModel: "deepseek-v4.1-flash",
    note: "主推 DeepSeek 按量（1:1 人民币直充），覆盖 GPT Pro / Claude / 图片视频，国内直连低延迟。",
  },
  {
    id: "odys",
    name: "Odys API（合作高稳通道）",
    badge: "30天 100% 在线",
    baseUrl: "https://api.odys.work",
    siteUrl: "https://api.odys.work/",
    defaultModel: "deepseek-v4.1-flash",
    note: "稳定低延迟聚合通道，覆盖 DeepSeek / GPT / Claude 主流模型，支持 Responses 协议。",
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

function normalizeOrigin(raw: string): string {
  const s = raw.trim().replace(/\/+$/, "");
  if (!s) return "https://agentied.top";
  if (/^https?:\/\//i.test(s)) return s.replace(/\/v1$/i, "");
  return `https://${s.replace(/\/v1$/i, "")}`;
}

export function ClientConfigModal() {
  const { configModalOpen, configModalSite, vault } = useAppStore();
  const [client, setClient] = useState<ClientId>("claude_code");
  const [baseUrl, setBaseUrl] = useState("https://agentied.top");
  const [providerName, setProviderName] = useState("Agentied API");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("deepseek-v4.1-flash");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (!configModalOpen) return;
    if (configModalSite?.baseUrl) {
      setBaseUrl(normalizeOrigin(configModalSite.baseUrl));
      setProviderName(configModalSite.name || configModalSite.baseUrl);
      setApiKey(configModalSite.apiKey || "");
      if (configModalSite.model) setModel(configModalSite.model);
    } else {
      setBaseUrl("https://agentied.top");
      setProviderName("Agentied API");
    }
    setCopiedId(null);
  }, [configModalOpen, configModalSite]);

  const cleanOrigin = useMemo(() => normalizeOrigin(baseUrl), [baseUrl]);
  const v1Url = `${cleanOrigin}/v1`;
  const displayKey = apiKey.trim() || "sk-你的API密钥";

  const snippets = useMemo(() => {
    if (client === "claude_code") {
      const jsonCfg = JSON.stringify(
        {
          env: {
            ANTHROPIC_BASE_URL: cleanOrigin,
            ANTHROPIC_AUTH_TOKEN: displayKey,
            ANTHROPIC_MODEL: model,
            ANTHROPIC_DEFAULT_SONNET_MODEL: model,
            ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
          },
        },
        null,
        2,
      );
      const bashCmd = `export ANTHROPIC_BASE_URL="${cleanOrigin}"\nexport ANTHROPIC_AUTH_TOKEN="${displayKey}"\nclaude --model "${model}"`;
      const psCmd = `$env:ANTHROPIC_BASE_URL="${cleanOrigin}"\n$env:ANTHROPIC_AUTH_TOKEN="${displayKey}"\nclaude --model "${model}"`;
      return { primaryLabel: "~/.claude/settings.json（推荐持久化）", primary: jsonCfg, secondaryLabel: "终端临时启动（macOS / Linux）", secondary: bashCmd, tertiaryLabel: "PowerShell 临时启动（Windows）", tertiary: psCmd };
    }
    if (client === "codex") {
      const tomlCfg = [
        `model_provider = "relay"`,
        `model = "${model}"`,
        `model_reasoning_effort = "high"`,
        ``,
        `[model_providers.relay]`,
        `name = "${providerName}"`,
        `base_url = "${v1Url}"`,
        `wire_api = "responses"`,
        `env_key = "RELAY_API_KEY"`,
      ].join("\n");
      const psCmd = `$env:RELAY_API_KEY="${displayKey}"\ncodex`;
      const bashCmd = `export RELAY_API_KEY="${displayKey}"\ncodex`;
      return { primaryLabel: "~/.codex/config.toml", primary: tomlCfg, secondaryLabel: "环境变量启动（macOS / Linux）", secondary: bashCmd, tertiaryLabel: "PowerShell 启动（Windows）", tertiary: psCmd };
    }
    if (client === "cursor") {
      const guide = [
        `1. 打开 Cursor → Settings → Models → OpenAI API Key`,
        `2. 填入 API Key：${displayKey}`,
        `3. 展开 "Override OpenAI Base URL (when using key)" 并填入：`,
        `   ${v1Url}`,
        `4. 点击 "+ Add Model" 添加模型 ID：`,
        `   ${model}`,
        `5. 开启开关并点击 Verify，出现绿色对勾即可使用。`,
      ].join("\n");
      return { primaryLabel: "Cursor / Windsurf / Cline 填写参数", primary: guide, secondaryLabel: "Base URL（一键复制）", secondary: v1Url, tertiaryLabel: null, tertiary: null };
    }
    const envCfg = [
      `OPENAI_BASE_URL=${v1Url}`,
      `OPENAI_API_KEY=${displayKey}`,
      `OPENAI_MODEL=${model}`,
    ].join("\n");
    const pySnippet = [
      `from openai import OpenAI`,
      ``,
      `client = OpenAI(base_url="${v1Url}", api_key="${displayKey}")`,
      `resp = client.chat.completions.create(`,
      `    model="${model}",`,
      `    messages=[{"role": "user", "content": "Hello!"}],`,
      `)`,
      `print(resp.choices[0].message.content)`,
    ].join("\n");
    return { primaryLabel: ".env / Cherry Studio 接口配置", primary: envCfg, secondaryLabel: "Python OpenAI SDK 最小调用", secondary: pySnippet, tertiaryLabel: null, tertiary: null };
  }, [client, cleanOrigin, v1Url, displayKey, model, providerName]);

  const setupCenterHref = useMemo(() => {
    const params = new URLSearchParams();
    const isOneKeyOrigin = cleanOrigin.includes("agentied.top") || cleanOrigin.includes("odys.work");
    params.set("mode", isOneKeyOrigin ? "onekey" : "custom");
    if (cleanOrigin) params.set("baseUrl", cleanOrigin);
    if (providerName.trim()) params.set("name", providerName.trim());
    if (model.trim()) {
      params.set("model", model.trim());
      params.set("rawModel", model.trim());
    }
    const clientMap: Record<ClientId, string> = {
      claude_code: "claude_code",
      codex: "codex_cli",
      cursor: "cursor",
      sdk: "openclaw_sdk",
    };
    params.set("client", clientMap[client]);
    return `/setup?${params.toString()}`;
  }, [cleanOrigin, providerName, model, client]);

  if (!configModalOpen) return null;

  const copyBlock = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1600);
  };

  const isAgentied = cleanOrigin.includes("agentied.top");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="客户端一键配置生成器"
      onClick={() => appStore.closeConfigGenerator()}
    >
      <div
        className="relative w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 bg-gradient-to-r from-blue-50/80 via-white to-indigo-50/75 px-5 py-4 dark:border-slate-800 dark:from-blue-950/35 dark:via-slate-900 dark:to-indigo-950/30">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-xs">
              <Terminal className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2 className="text-[15.5px] font-bold text-slate-900 dark:text-white">
                AI 客户端一键配置生成器
              </h2>
              <p className="text-[12px] text-slate-500 dark:text-slate-400">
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
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              aria-label="关闭弹窗"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        <div className="max-h-[80vh] overflow-y-auto px-5 py-4 space-y-4">
          {/* Quick Provider Presets (Self-Operated First + User's Vault Stations) */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                1. 选择中转站（推荐主力或从你的 Vault 一键带入）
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
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {RECOMMENDED_PROVIDERS.map((p) => {
                const active = cleanOrigin === normalizeOrigin(p.baseUrl);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setBaseUrl(p.baseUrl);
                      setProviderName(p.name);
                      setModel(p.defaultModel);
                    }}
                    className={`rounded-xl border p-3 text-left transition ${
                      active
                        ? "border-blue-500 bg-blue-50/75 ring-1 ring-blue-500/30 dark:border-blue-500 dark:bg-blue-950/35"
                        : "border-slate-200 bg-slate-50/60 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-bold text-slate-900 dark:text-white">{p.name}</span>
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300">
                        {p.badge}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-blue-600 dark:text-blue-400">{p.baseUrl}</div>
                    <p className="mt-1 text-[11px] leading-snug text-slate-500 dark:text-slate-400">{p.note}</p>
                  </button>
                );
              })}
            </div>

            {vault.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium text-slate-400">从 Vault 带入：</span>
                {vault.slice(0, 6).map((v) => (
                  <button
                    key={v.domain}
                    type="button"
                    onClick={() => {
                      setBaseUrl(v.baseUrl || `https://${v.domain}`);
                      setProviderName(v.name || v.domain);
                      const firstKey = v.keys?.[0]?.apiKey || v.apiKey || "";
                      if (firstKey) setApiKey(firstKey);
                      if (v.model) setModel(v.model);
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    {v.name || v.domain}
                  </button>
                ))}
              </div>
            )}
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
                onChange={(e) => setBaseUrl(e.target.value)}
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
          <div>
            <div className="mb-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-300">
              2. 选择客户端并一键复制配置
            </div>
            <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1 sm:grid-cols-4 dark:bg-slate-800/80">
              {CLIENT_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setClient(t.id)}
                  className={`rounded-lg px-2 py-1.5 text-[12px] font-semibold transition ${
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
          <div className="space-y-2.5">
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-950 text-slate-100 dark:border-slate-800">
              <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2 text-[11.5px] text-slate-400">
                <span className="inline-flex items-center gap-1.5 font-mono">
                  <Code2 className="h-3.5 w-3.5 text-blue-400" />
                  {snippets.primaryLabel}
                </span>
                <button
                  type="button"
                  onClick={() => copyBlock("primary", snippets.primary)}
                  className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-blue-500"
                >
                  {copiedId === "primary" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedId === "primary" ? "已复制" : "一键复制"}
                </button>
              </div>
              <pre className="overflow-x-auto p-3.5 font-mono text-[12px] leading-relaxed text-emerald-300">
                {snippets.primary}
              </pre>
            </div>

            {snippets.secondary && (
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-900 text-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-1.5 text-[11.5px] text-slate-400">
                  <span>{snippets.secondaryLabel}</span>
                  <button
                    type="button"
                    onClick={() => copyBlock("secondary", snippets.secondary!)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:border-blue-400 hover:text-white"
                  >
                    {copiedId === "secondary" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {copiedId === "secondary" ? "已复制" : "复制"}
                  </button>
                </div>
                <pre className="overflow-x-auto p-3 font-mono text-[11.5px] leading-relaxed text-sky-200">
                  {snippets.secondary}
                </pre>
              </div>
            )}

            {snippets.tertiary && (
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-900 text-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-1.5 text-[11.5px] text-slate-400">
                  <span>{snippets.tertiaryLabel}</span>
                  <button
                    type="button"
                    onClick={() => copyBlock("tertiary", snippets.tertiary!)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:border-blue-400 hover:text-white"
                  >
                    {copiedId === "tertiary" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {copiedId === "tertiary" ? "已复制" : "复制"}
                  </button>
                </div>
                <pre className="overflow-x-auto p-3 font-mono text-[11.5px] leading-relaxed text-amber-200">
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
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white shadow-xs transition hover:bg-blue-500"
              >
                打开完整 10 秒配置中心 (/setup)
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <a
                href="https://agentied.top/"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
              >
                <Sparkles className="h-3 w-3" />
                前往 Agentied API 获取稳定 Key ↗
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
