import { useEffect, useMemo, useState } from "react";
import { Link, useSearch } from "wouter";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Eye,
  EyeOff,
  FlaskConical,
  Globe,
  Info,
  KeyRound,
  Layers,
  RotateCcw,
  Scale,
  Server,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Zap,
} from "lucide-react";
import { useAppStore } from "../lib/store";
import { buildSelfOpUrl } from "../lib/utm";

type ProviderMode = "custom" | "onekey";
type OneKeyRouteId = "agentied" | "odys";
type SetupClientId =
  | "claude_code"
  | "cherry_studio"
  | "cursor"
  | "cline_roo"
  | "codex_cli"
  | "openclaw_sdk";
type ClineProviderMode = "openai" | "anthropic";
type NodeSnippetMode = "fetch" | "sdk";

interface OneKeyRoute {
  id: OneKeyRouteId;
  name: string;
  roleBadge: string;
  baseUrl: string;
  siteUrl: string;
  note: string;
  protocols: string[];
}

const ONEKEY_ROUTES: OneKeyRoute[] = [
  {
    id: "agentied",
    name: "Agentied API（主力透明底座）",
    roleBadge: "1:1 人民币直算 · 主力",
    baseUrl: "https://agentied.top",
    siteUrl: "https://agentied.top/",
    note: "一把 Key 跑全模型（DeepSeek / GPT Pro 0.15x / Claude 成本价 / 图片视频），原生支持 Anthropic Messages 与 Responses 协议。",
    protocols: ["OpenAI Chat", "Responses API", "Anthropic Messages"],
  },
  {
    id: "odys",
    name: "Odys API（自动高稳备线）",
    roleBadge: "30天高稳 · 备线",
    baseUrl: "https://api.odys.work",
    siteUrl: "https://api.odys.work/",
    note: "低延迟高稳合作备线，主力波动或需要隔离生产流量时可 10 秒切备线，支持 Responses 协议与主流编码模型。",
    protocols: ["OpenAI Chat", "Responses API", "Anthropic Messages"],
  },
];

const MODEL_PRESETS: Array<{ id: string; label: string; tag: string }> = [
  { id: "deepseek-v3.2", label: "deepseek-v3.2", tag: "高频高性价比" },
  { id: "deepseek-v4.1-flash", label: "deepseek-v4.1-flash", tag: "Agentied 主推" },
  { id: "claude-sonnet-5-5", label: "claude-sonnet-5-5", tag: "Coding 主力" },
  { id: "claude-opus-5-5", label: "claude-opus-5-5", tag: "深度推理" },
  { id: "gpt-6.2-sol", label: "gpt-6.2-sol", tag: "Codex 推荐" },
  { id: "gemini-4-carbon", label: "gemini-4-carbon", tag: "长上下文" },
];

const CLIENT_TABS: Array<{
  id: SetupClientId;
  label: string;
  sub: string;
  protoTag: string;
}> = [
  { id: "claude_code", label: "Claude Code", sub: "~/.claude/settings.json", protoTag: "Anthropic" },
  { id: "cherry_studio", label: "Cherry Studio", sub: "3 项粘贴 / JSON", protoTag: "GUI 桌面" },
  { id: "cursor", label: "Cursor", sub: "Override Base URL", protoTag: "OpenAI /v1" },
  { id: "cline_roo", label: "Cline / Roo Code", sub: "VS Code 插件", protoTag: "缓存指引" },
  { id: "codex_cli", label: "Codex CLI", sub: "~/.codex/config.toml", protoTag: "Responses" },
  { id: "openclaw_sdk", label: "OpenClaw / SDK", sub: ".env / Py / Node", protoTag: "代码验真" },
];

const CURSOR_CHECKLIST_ITEMS = [
  {
    id: "disable_builtin",
    title: "关闭冲突的内置官方模型开关",
    detail: "在 Cursor Settings → Models 中取消勾选同名的官方内置模型（避免优先走官方额度或名称冲突）。",
  },
  {
    id: "add_exact_raw",
    title: "通过「+ Add Model」录入精确原始模型 ID",
    detail: "大小写与前缀必须和对方中转站模型广场完全一致，不要手写成简称。",
  },
  {
    id: "override_v1",
    title: "开启「Override OpenAI Base URL」并确认带 /v1",
    detail: "Cursor 要求完整 /v1 路径；点 Verify 前确保列表里首个勾选的模型在对方站真实存在。",
  },
  {
    id: "select_in_chat",
    title: "在对话窗口切换至刚添加的自定义模型并试发 1 条",
    detail: "核对首字延迟与正常流式输出（注：Tab 补全等专属功能受 Cursor 客户端策略限制）。",
  },
] as const;

const PITFALL_CHECKLIST = [
  {
    num: "①",
    title: "检查 rawModelName 前后缀（防 404 / 找不到模型）",
    tag: "别名失配高发",
    tone: "amber",
    desc: "很多中转站并不会用标准短名，而是保留上游前缀或通道后缀（例如 deepseek-ai/DeepSeek-V3.2、Pro/deepseek-ai/DeepSeek-V3.2）。从比价页点入本页时会自动带入原始名；手动填写时请直接复制对方模型广场的精确字符（区分大小写）。",
  },
  {
    num: "②",
    title: "Claude Code 必须站点支持 Anthropic Messages 协议",
    tag: "协议硬门槛",
    tone: "blue",
    desc: "Claude Code 底层请求的是 /v1/messages，而非 OpenAI 的 /v1/chat/completions，且 ANTHROPIC_BASE_URL 末尾不要加 /v1。若站点仅支持 OpenAI 转发，会报 404 或导致工具调用与 Prompt Cache 失效。",
  },
  {
    num: "③",
    title: "Codex CLI 必须站点支持 Responses API",
    tag: "wire_api = responses",
    tone: "indigo",
    desc: "Codex CLI 默认以 wire_api = \"responses\" 请求 /v1/responses。仅兼容旧版 Chat Completions 的中转站会直接 404/400 或卡死无工具输出；使用前先看榜单「Responses」协议标签或跑下方 curl 3 秒探活。",
  },
  {
    num: "④",
    title: "非 default 分组需在对方控制台绑对令牌分组",
    tag: "防 403 / 暗按高倍率扣费",
    tone: "rose",
    desc: "大量低价或特惠模型（如 svip / gpt-pro / claude 专属分组）不在 default 组内。新建 API Key 时务必在对方控制台把令牌分组选对，否则不仅可能 403 无可用渠道，还可能静默按高倍率默认组扣费。",
  },
] as const;

interface ProtocolFlags {
  rawList: string[];
  hasAnthropic: boolean;
  hasResponses: boolean;
  hasChat: boolean;
}

function parseClientParam(raw: string | null): SetupClientId | null {
  if (!raw) return null;
  const k = raw.trim().toLowerCase();
  if (["claude", "claude_code", "claude-code", "claudecode"].includes(k)) return "claude_code";
  if (["cherry", "cherry_studio", "cherry-studio", "cherrystudio"].includes(k)) return "cherry_studio";
  if (["cursor"].includes(k)) return "cursor";
  if (["cline", "roo", "roo_code", "roo-code", "cline_roo", "cline-roo"].includes(k)) return "cline_roo";
  if (["codex", "codex_cli", "codex-cli"].includes(k)) return "codex_cli";
  if (["sdk", "openai", "openai_sdk", "openai-sdk", "openclaw", "openclaw_sdk", "openclaw-sdk"].includes(k)) {
    return "openclaw_sdk";
  }
  return null;
}

function parseProtocolParam(raw: string | null): ProtocolFlags {
  if (!raw || !raw.trim()) {
    return { rawList: [], hasAnthropic: false, hasResponses: false, hasChat: false };
  }
  const parts = raw
    .split(/[,;|+/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const lower = parts.map((p) => p.toLowerCase());
  return {
    rawList: parts,
    hasAnthropic: lower.some((p) => p.includes("anthropic") || p.includes("claude") || p.includes("messages")),
    hasResponses: lower.some((p) => p.includes("response")),
    hasChat: lower.some((p) => p.includes("openai") || p.includes("chat")),
  };
}

function normalizeUrls(raw: string, placeholderOrigin: string): {
  isPlaceholder: boolean;
  origin: string;
  v1Url: string;
} {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) {
    return {
      isPlaceholder: true,
      origin: placeholderOrigin,
      v1Url: `${placeholderOrigin}/v1`,
    };
  }
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const stripped = withProto
    .replace(/\/v1\/(?:chat\/completions|messages|responses)$/i, "")
    .replace(/\/(?:chat\/completions|messages|responses)$/i, "")
    .replace(/\/v1$/i, "")
    .replace(/\/+$/, "");
  const origin = stripped || placeholderOrigin;
  return {
    isPlaceholder: false,
    origin,
    v1Url: `${origin}/v1`,
  };
}

function escDoubleQuoted(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

function escPowerShellSingle(s: string): string {
  return s.replace(/'/g, "''").replace(/\r?\n/g, " ");
}

function escBashSingle(s: string): string {
  return s.replace(/'/g, "'\"'\"'").replace(/\r?\n/g, " ");
}

function copyTextFallback(text: string): boolean {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to textarea fallback
  }
  try {
    if (typeof document === "undefined") return false;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function maskKeyPreview(key: string): string {
  const k = key.trim();
  if (!k) return "sk-你的API密钥";
  if (k.length <= 10) return `${k.slice(0, 3)}••••••`;
  return `${k.slice(0, 6)}••••••••${k.slice(-4)}`;
}

interface CodeSnippetCardProps {
  id: string;
  title: string;
  badge?: string;
  code: string;
  accent?: "emerald" | "sky" | "amber" | "violet";
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
}

function CodeSnippetCard({
  id,
  title,
  badge,
  code,
  accent = "emerald",
  copiedId,
  onCopy,
}: CodeSnippetCardProps) {
  const isCopied = copiedId === id;
  const codeColor =
    accent === "sky"
      ? "text-sky-200"
      : accent === "amber"
        ? "text-amber-200"
        : accent === "violet"
          ? "text-violet-200"
          : "text-emerald-300";

  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-950 text-slate-100 shadow-xs dark:border-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-900/80 px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Code2 className="h-3.5 w-3.5 shrink-0 text-blue-400" />
          <span className="truncate font-mono text-[12px] font-medium text-slate-200">{title}</span>
          {badge && (
            <span className="shrink-0 rounded-md bg-slate-800 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-300">
              {badge}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => onCopy(id, code)}
          className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition ${
            isCopied
              ? "bg-emerald-600 text-white"
              : "bg-blue-600 text-white hover:bg-blue-500"
          }`}
        >
          {isCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {isCopied ? "已复制" : "一键复制"}
        </button>
      </div>
      <pre className={`max-w-full overflow-x-auto p-3.5 font-mono text-[12px] leading-relaxed ${codeColor}`}>
        {code}
      </pre>
    </div>
  );
}

interface CopyFieldCardProps {
  id: string;
  step: string;
  label: string;
  value: string;
  displayValue?: string;
  hint?: string;
  highlightTone?: "default" | "amber" | "emerald";
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
  extraCopies?: Array<{ id: string; label: string; value: string }>;
}

function CopyFieldCard({
  id,
  step,
  label,
  value,
  displayValue,
  hint,
  highlightTone = "default",
  copiedId,
  onCopy,
  extraCopies,
}: CopyFieldCardProps) {
  const isCopied = copiedId === id;
  const borderCls =
    highlightTone === "amber"
      ? "border-amber-300 bg-amber-50/60 dark:border-amber-800/80 dark:bg-amber-950/25"
      : highlightTone === "emerald"
        ? "border-emerald-200 bg-emerald-50/50 dark:border-emerald-900/70 dark:bg-emerald-950/20"
        : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/70";

  return (
    <div className={`flex min-w-0 flex-col justify-between gap-2.5 rounded-xl border p-3.5 ${borderCls}`}>
      <div className="min-w-0 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-200">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-blue-600/10 text-[11px] font-bold text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
              {step}
            </span>
            <span className="truncate">{label}</span>
          </span>
          <button
            type="button"
            onClick={() => onCopy(id, value)}
            className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition ${
              isCopied
                ? "bg-emerald-600 text-white"
                : "border border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-500"
            }`}
          >
            {isCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {isCopied ? "已复制" : "复制"}
          </button>
        </div>
        <div className="rounded-lg bg-slate-950/95 px-2.5 py-2 font-mono text-[12px] break-all text-emerald-300 dark:bg-slate-950">
          {displayValue ?? value}
        </div>
        {hint && <p className="text-[11.5px] leading-snug text-slate-500 dark:text-slate-400">{hint}</p>}
      </div>

      {extraCopies && extraCopies.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-200/70 pt-2 dark:border-slate-800">
          {extraCopies.map((ec) => {
            const subCopied = copiedId === ec.id;
            return (
              <button
                key={ec.id}
                type="button"
                onClick={() => onCopy(ec.id, ec.value)}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] transition ${
                  subCopied
                    ? "border-emerald-500 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                    : "border-slate-200 bg-slate-50 text-slate-600 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300"
                }`}
              >
                {subCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {subCopied ? "已复制" : ec.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function SetupCenterPage() {
  const { vault } = useAppStore();
  const wouterSearch = useSearch();

  const [mode, setMode] = useState<ProviderMode>("custom");
  const [oneKeyRouteId, setOneKeyRouteId] = useState<OneKeyRouteId>("agentied");
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [stationName, setStationName] = useState("");
  const [canonicalModel, setCanonicalModel] = useState("");
  const [rawModelName, setRawModelName] = useState("deepseek-v3.2");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [protocolRaw, setProtocolRaw] = useState("");
  const [clientTab, setClientTab] = useState<SetupClientId>("claude_code");
  const [clineProvider, setClineProvider] = useState<ClineProviderMode>("openai");
  const [nodeSnippetMode, setNodeSnippetMode] = useState<NodeSnippetMode>("fetch");
  const [cursorChecks, setCursorChecks] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [prefillBanner, setPrefillBanner] = useState<string | null>(null);

  // Sync URL query params (`mode`, `baseUrl`, `name`, `model`, `rawModel`, `client`, `protocol`)
  useEffect(() => {
    const rawSearch = typeof window !== "undefined" ? window.location.search : wouterSearch;
    const sp = new URLSearchParams(rawSearch);

    const qMode = sp.get("mode")?.trim().toLowerCase() || "";
    const qBaseUrl = sp.get("baseUrl")?.trim() || "";
    const qName = sp.get("name")?.trim() || "";
    const qModel = sp.get("model")?.trim() || "";
    const qRawModel = sp.get("rawModel")?.trim() || "";
    const qClient = sp.get("client")?.trim() || "";
    const qProtocol = sp.get("protocol")?.trim() || "";

    const hasAnyParam = Boolean(qMode || qBaseUrl || qName || qModel || qRawModel || qClient || qProtocol);
    if (!hasAnyParam) return;

    const isOdysUrl = /odys\.work/i.test(qBaseUrl);
    const isAgentiedUrl = /agentied\.top/i.test(qBaseUrl);

    if (qMode === "onekey") {
      setMode("onekey");
      setOneKeyRouteId(isOdysUrl ? "odys" : "agentied");
      if (!qModel && !qRawModel) {
        setCanonicalModel("");
        setRawModelName("deepseek-v4.1-flash");
      }
    } else if (qMode === "custom") {
      setMode("custom");
      setCustomBaseUrl(qBaseUrl);
    } else if (isAgentiedUrl || isOdysUrl) {
      setMode("onekey");
      setOneKeyRouteId(isOdysUrl ? "odys" : "agentied");
    } else if (qBaseUrl || qName || qRawModel || qModel) {
      setMode("custom");
      setCustomBaseUrl(qBaseUrl);
    }

    setStationName(qName);
    if (qModel || qRawModel) {
      setCanonicalModel(qModel);
      setRawModelName(qRawModel || qModel);
    }

    const parsedClient = parseClientParam(qClient);
    if (parsedClient) setClientTab(parsedClient);

    setProtocolRaw(qProtocol);
    if (qProtocol) {
      const pf = parseProtocolParam(qProtocol);
      if (pf.hasAnthropic && !pf.hasChat) {
        setClineProvider("anthropic");
      }
    }

    const summaryParts: string[] = [];
    if (qMode === "onekey" || isAgentiedUrl || isOdysUrl) {
      summaryParts.push(isOdysUrl ? "One-Key 备线 (Odys)" : "RelayPrice One-Key");
    } else if (qName) {
      summaryParts.push(qName);
    } else if (qBaseUrl) {
      summaryParts.push(qBaseUrl);
    }
    if (qRawModel && qModel && qRawModel.toLowerCase() !== qModel.toLowerCase()) {
      summaryParts.push(`原始调用名 ${qRawModel}（标准名 ${qModel}）`);
    } else if (qRawModel || qModel) {
      summaryParts.push(`模型 ${qRawModel || qModel}`);
    }
    if (qProtocol) summaryParts.push(`协议 ${qProtocol}`);
    if (summaryParts.length > 0) {
      setPrefillBanner(summaryParts.join(" · "));
    }
  }, [wouterSearch]);

  const activeOneKeyRoute = useMemo(
    () => ONEKEY_ROUTES.find((r) => r.id === oneKeyRouteId) ?? ONEKEY_ROUTES[0]!,
    [oneKeyRouteId],
  );

  const urlInfo = useMemo(() => {
    if (mode === "onekey") {
      return normalizeUrls(activeOneKeyRoute.baseUrl, activeOneKeyRoute.baseUrl);
    }
    return normalizeUrls(customBaseUrl, "https://your-relay-station.com");
  }, [mode, activeOneKeyRoute, customBaseUrl]);

  const effectiveModel = useMemo(
    () => rawModelName.trim() || canonicalModel.trim() || "deepseek-v3.2",
    [rawModelName, canonicalModel],
  );

  const aliasMismatch = useMemo(() => {
    const raw = rawModelName.trim();
    const can = canonicalModel.trim();
    return Boolean(raw && can && raw.toLowerCase() !== can.toLowerCase());
  }, [rawModelName, canonicalModel]);

  const looksNamespacedAlias = useMemo(() => {
    const raw = rawModelName.trim();
    return raw.includes("/") || raw.includes(":");
  }, [rawModelName]);

  const providerDisplayName = useMemo(() => {
    if (mode === "onekey") {
      return oneKeyRouteId === "odys" ? "Odys API (One-Key Backup)" : "Agentied API (One-Key)";
    }
    if (stationName.trim()) return stationName.trim();
    if (!urlInfo.isPlaceholder) {
      try {
        return new URL(urlInfo.origin).hostname;
      } catch {
        return urlInfo.origin;
      }
    }
    return "Custom Relay";
  }, [mode, oneKeyRouteId, stationName, urlInfo]);

  const displayKey = apiKey.trim() || "sk-你的API密钥";
  const hasRealKey = Boolean(apiKey.trim());
  const maskedDisplayKey = showKey ? displayKey : hasRealKey ? maskKeyPreview(apiKey) : displayKey;

  const protocolFlags = useMemo(() => {
    if (mode === "onekey") {
      return {
        rawList: activeOneKeyRoute.protocols,
        hasAnthropic: true,
        hasResponses: true,
        hasChat: true,
      };
    }
    return parseProtocolParam(protocolRaw);
  }, [mode, activeOneKeyRoute, protocolRaw]);

  const protocolWarning = useMemo(() => {
    if (mode === "onekey" || protocolFlags.rawList.length === 0) return null;
    if (clientTab === "claude_code" && !protocolFlags.hasAnthropic) {
      return {
        title: "当前站点带入的协议标签未包含 Anthropic Messages",
        detail: `已检测到协议标签：${protocolFlags.rawList.join(" / ")}。Claude Code 必须站点支持 /v1/messages（Anthropic 原生协议），否则会返回 404 或工具调用异常。`,
      };
    }
    if (clientTab === "codex_cli" && !protocolFlags.hasResponses) {
      return {
        title: "当前站点带入的协议标签未包含 Responses API",
        detail: `已检测到协议标签：${protocolFlags.rawList.join(" / ")}。Codex CLI 的 wire_api = "responses" 需要站点支持 /v1/responses，建议先运行下方 curl 探活验证。`,
      };
    }
    return null;
  }, [mode, protocolFlags, clientTab]);

  const triggerCopy = (id: string, text: string) => {
    copyTextFallback(text);
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 1800);
  };

  const handleCopyShareLink = () => {
    const params = new URLSearchParams();
    params.set("mode", mode);
    if (mode === "onekey") {
      params.set("baseUrl", activeOneKeyRoute.baseUrl);
      params.set("name", activeOneKeyRoute.name);
    } else {
      if (customBaseUrl.trim()) params.set("baseUrl", urlInfo.origin);
      if (stationName.trim()) params.set("name", stationName.trim());
    }
    if (canonicalModel.trim()) params.set("model", canonicalModel.trim());
    if (rawModelName.trim()) params.set("rawModel", rawModelName.trim());
    params.set("client", clientTab);
    if (protocolRaw.trim() && mode === "custom") params.set("protocol", protocolRaw.trim());
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const shareUrl = `${origin}/setup?${params.toString()}`;
    triggerCopy("share_link", shareUrl);
  };

  const handleReset = () => {
    setMode("custom");
    setCustomBaseUrl("");
    setStationName("");
    setCanonicalModel("");
    setRawModelName("deepseek-v3.2");
    setApiKey("");
    setProtocolRaw("");
    setPrefillBanner(null);
    setCopiedId(null);
  };

  const snippets = useMemo(() => {
    const { origin, v1Url } = urlInfo;
    const key = displayKey;
    const m = effectiveModel;
    const pName = providerDisplayName;

    // 1. Claude Code
    const claudeJson = JSON.stringify(
      {
        env: {
          ANTHROPIC_BASE_URL: origin,
          ANTHROPIC_AUTH_TOKEN: key,
          ANTHROPIC_MODEL: m,
          ANTHROPIC_DEFAULT_SONNET_MODEL: m,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: m,
        },
      },
      null,
      2,
    );
    const claudeBash = `export ANTHROPIC_BASE_URL='${escBashSingle(origin)}' ANTHROPIC_AUTH_TOKEN='${escBashSingle(key)}' && claude --model '${escBashSingle(m)}'`;
    const claudePs = `$env:ANTHROPIC_BASE_URL='${escPowerShellSingle(origin)}'; $env:ANTHROPIC_AUTH_TOKEN='${escPowerShellSingle(key)}'; claude --model '${escPowerShellSingle(m)}'`;

    // 2. Cherry Studio
    const cherryJson = JSON.stringify(
      {
        id: `relay-${pName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "custom"}`,
        name: pName,
        type: "openai",
        apiHost: origin,
        apiKey: key,
        models: [
          {
            id: m,
            name: m,
            group: "default",
          },
        ],
      },
      null,
      2,
    );

    // 3. Cursor
    const cursorSummary = [
      `# Cursor 自定义模型配置（${pName}）`,
      `1. 打开 Cursor Settings → Models → OpenAI API Key`,
      `2. OpenAI API Key: ${key}`,
      `3. 开启 "Override OpenAI Base URL (when using key)" 填入:`,
      `   ${v1Url}`,
      `4. 关闭不需要/同名的内置模型开关，点击 "+ Add Model" 添加精确模型 ID:`,
      `   ${m}`,
      `5. 点击 Verify 确认出现绿色对勾，在聊天窗口切换至该模型即可。`,
    ].join("\n");

    // 4. Cline / Roo Code
    const clineBaseUrl = clineProvider === "anthropic" ? origin : v1Url;
    const clineJson = JSON.stringify(
      clineProvider === "anthropic"
        ? {
            apiProvider: "anthropic",
            anthropicBaseUrl: origin,
            apiKey: key,
            apiModelId: m,
            enablePromptCaching: true,
          }
        : {
            apiProvider: "openai",
            openAiBaseUrl: v1Url,
            openAiApiKey: key,
            openAiModelId: m,
            openAiModelInfo: {
              supportsPromptCache: true,
              supportsImages: false,
              contextWindow: 128000,
              maxTokens: 8192,
            },
          },
      null,
      2,
    );

    // 5. Codex CLI
    const codexToml = [
      `model_provider = "relay"`,
      `model = ${JSON.stringify(m)}`,
      `model_reasoning_effort = "high"`,
      ``,
      `[model_providers.relay]`,
      `name = ${JSON.stringify(pName)}`,
      `base_url = ${JSON.stringify(v1Url)}`,
      `wire_api = "responses"`,
      `env_key = "RELAY_API_KEY"`,
    ].join("\n");
    const codexBash = `export RELAY_API_KEY='${escBashSingle(key)}' && codex`;
    const codexPs = `$env:RELAY_API_KEY='${escPowerShellSingle(key)}'; codex`;
    const codexProbeCurl = `curl -sS '${escBashSingle(v1Url)}/responses' \\\n  -H 'Authorization: Bearer ${escBashSingle(key)}' \\\n  -H 'Content-Type: application/json' \\\n  -d '${escBashSingle(JSON.stringify({ model: m, input: "Reply OK" }))}'`;

    // 6. OpenClaw / OpenAI SDK
    const dotEnv = [
      `# OpenClaw / OpenAI Compatible 通用环境变量`,
      `OPENAI_BASE_URL=${v1Url}`,
      `OPENAI_API_KEY=${key}`,
      `OPENAI_MODEL=${m}`,
    ].join("\n");

    const pySdk = [
      `import time`,
      `from openai import OpenAI`,
      ``,
      `client = OpenAI(`,
      `    base_url=${JSON.stringify(v1Url)},`,
      `    api_key=${JSON.stringify(key)},`,
      `)`,
      ``,
      `t0 = time.perf_counter()`,
      `resp = client.chat.completions.create(`,
      `    model=${JSON.stringify(m)},`,
      `    messages=[{"role": "user", "content": "请回复 OK 并确认连通"}],`,
      `    max_tokens=64,`,
      `)`,
      `print(f"Elapsed: {(time.perf_counter() - t0) * 1000:.0f}ms")`,
      `print("Returned Model:", resp.model)`,
      `print("Usage:", resp.usage)`,
      `print("Reply:", resp.choices[0].message.content)`,
    ].join("\n");

    const nodeFetch = [
      `// Node.js 18+ 零依赖原生 fetch 验真脚本（可直接 node verify.mjs 运行）`,
      `const started = Date.now();`,
      `const res = await fetch("${escDoubleQuoted(v1Url)}/chat/completions", {`,
      `  method: "POST",`,
      `  headers: {`,
      `    "Content-Type": "application/json",`,
      `    Authorization: "Bearer ${escDoubleQuoted(key)}",`,
      `  },`,
      `  body: JSON.stringify({`,
      `    model: ${JSON.stringify(m)},`,
      `    messages: [{ role: "user", content: "Reply OK if reachable." }],`,
      `    max_tokens: 64,`,
      `  }),`,
      `});`,
      `const data = await res.json();`,
      `console.log("HTTP:", res.status, "Elapsed:", \`\${Date.now() - started}ms\`);`,
      `console.log("Returned Model:", data.model, "Usage:", data.usage);`,
      `console.log("Reply:", data.choices?.[0]?.message?.content ?? data);`,
    ].join("\n");

    const nodeSdk = [
      `// npm i openai`,
      `import OpenAI from "openai";`,
      ``,
      `const client = new OpenAI({`,
      `  baseURL: ${JSON.stringify(v1Url)},`,
      `  apiKey: ${JSON.stringify(key)},`,
      `});`,
      ``,
      `const started = Date.now();`,
      `const resp = await client.chat.completions.create({`,
      `  model: ${JSON.stringify(m)},`,
      `  messages: [{ role: "user", content: "Reply OK if reachable." }],`,
      `  max_tokens: 64,`,
      `});`,
      `console.log("Elapsed:", \`\${Date.now() - started}ms\`, "Model:", resp.model);`,
      `console.log("Usage:", resp.usage);`,
      `console.log("Reply:", resp.choices[0]?.message?.content);`,
    ].join("\n");

    return {
      claudeJson,
      claudeBash,
      claudePs,
      cherryJson,
      cursorSummary,
      clineBaseUrl,
      clineJson,
      codexToml,
      codexBash,
      codexPs,
      codexProbeCurl,
      dotEnv,
      pySdk,
      nodeFetch,
      nodeSdk,
    };
  }, [urlInfo, displayKey, effectiveModel, providerDisplayName, clineProvider]);

  const activeOneKeyOutboundUrl = useMemo(
    () =>
      buildSelfOpUrl(activeOneKeyRoute.siteUrl, "setup_onekey", {
        model: effectiveModel,
        content: activeOneKeyRoute.id,
      }),
    [activeOneKeyRoute, effectiveModel],
  );

  return (
    <div className="space-y-5">
      {/* Top Hero Banner — 100% Free & Zero-Registration */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-200/90 bg-gradient-to-br from-blue-50/85 via-white to-emerald-50/60 p-5 shadow-xs sm:p-6 dark:border-slate-800 dark:from-slate-900 dark:via-slate-900 dark:to-blue-950/35">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-[12px] font-semibold text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">
                <Zap className="h-3.5 w-3.5 shrink-0" />
                永久免费 · 无需注册登录 · 选好模型与通道 10 秒复制即用
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-slate-200/90 bg-white/85 px-2.5 py-1 text-[11.5px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                零知识本机拼接 · Key 绝不上传
              </span>
            </div>

            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-xs">
                <Terminal className="h-5 w-5" />
              </span>
              <h1 className="text-[22px] font-bold tracking-tight text-slate-900 sm:text-[26px] dark:text-white">
                10 秒客户端配置中心
              </h1>
            </div>

            <p className="max-w-3xl text-[13.5px] leading-relaxed text-slate-600 dark:text-slate-300">
              一站生成 <strong className="font-semibold text-slate-900 dark:text-white">Claude Code、Cherry Studio、Cursor、Cline / Roo Code、Codex CLI、OpenClaw / OpenAI SDK</strong> 的实测可用配置。自动处理末尾{" "}
              <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[12px] text-slate-800 dark:bg-slate-800 dark:text-slate-200">/v1</code>{" "}
              规则与第三方站原始模型名（<code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[12px] text-slate-800 dark:bg-slate-800 dark:text-slate-200">rawModelName</code>），支持全网任意第三方中转站与 RelayPrice One-Key。
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyShareLink}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-[12.5px] font-semibold transition ${
                copiedId === "share_link"
                  ? "border-emerald-500 bg-emerald-600 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              }`}
              title="复制带当前站点、模型与客户端参数的链接（绝不包含你的 API Key）"
            >
              {copiedId === "share_link" ? <Check className="h-3.5 w-3.5" /> : <Share2 className="h-3.5 w-3.5" />}
              {copiedId === "share_link" ? "已复制配置链接（不含 Key）" : "复制本页配置链接"}
            </button>

            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12.5px] font-semibold text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Scale className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              去全市场比价
            </Link>

            <Link
              href={`/playground?model=${encodeURIComponent(canonicalModel || effectiveModel)}`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12.5px] font-semibold text-slate-700 transition hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <FlaskConical className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
              免费沙盒实测
            </Link>
          </div>
        </div>

        {/* Auto Pre-fill Notice from URL Query Params */}
        {prefillBanner && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200/80 bg-blue-50/80 px-3.5 py-2.5 text-[12.5px] text-blue-900 dark:border-blue-900/70 dark:bg-blue-950/45 dark:text-blue-200">
            <div className="flex min-w-0 items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
              <span className="break-all">
                <strong className="font-semibold">已自动带入上下文：</strong>
                {prefillBanner}
              </span>
            </div>
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white/90 px-2.5 py-1 text-[11.5px] font-medium text-slate-600 hover:text-slate-900 dark:bg-slate-900/80 dark:text-slate-300"
            >
              <RotateCcw className="h-3 w-3" />
              清空重置
            </button>
          </div>
        )}
      </section>

      {/* Step 1: Equal-Weight Provider Mode Switcher + Config Form */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs sm:p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-blue-600 text-[12px] font-bold text-white">
              1
            </span>
            <h2 className="text-[15.5px] font-bold text-slate-900 dark:text-white">
              选择通道模式并确认 Base URL 与原始模型名
            </h2>
          </div>
          <span className="text-[12px] text-slate-500 dark:text-slate-400">
            第三方中转站与 One-Key 权重对等，随时切换
          </span>
        </div>

        {/* 2 Equal-Weight Mode Selector Cards */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <button
            type="button"
            onClick={() => setMode("custom")}
            className={`flex flex-col items-start gap-1.5 rounded-xl border p-4 text-left transition ${
              mode === "custom"
                ? "border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30 dark:border-blue-500 dark:bg-blue-950/35"
                : "border-slate-200 bg-slate-50/60 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/40"
            }`}
          >
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[14px] font-bold text-slate-900 dark:text-white">
                <Globe className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                模式 A：使用任意第三方中转站
              </span>
              <span className="rounded-full bg-blue-100 px-2.5 py-0.5 text-[11px] font-semibold text-blue-800 dark:bg-blue-950/80 dark:text-blue-300">
                自定义 Base URL &amp; 原始模型名
              </span>
            </div>
            <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
              适配全网任意 New API / One API / OpenRouter 等第三方站点。填入对方域名、原始调用名与本地 Key，10 秒复制即走，零绑定。
            </p>
          </button>

          <button
            type="button"
            onClick={() => setMode("onekey")}
            className={`flex flex-col items-start gap-1.5 rounded-xl border p-4 text-left transition ${
              mode === "onekey"
                ? "border-emerald-500 bg-emerald-50/70 ring-1 ring-emerald-500/30 dark:border-emerald-500 dark:bg-emerald-950/35"
                : "border-slate-200 bg-slate-50/60 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/40"
            }`}
          >
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[14px] font-bold text-slate-900 dark:text-white">
                <Sparkles className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                模式 B：使用 RelayPrice One-Key
              </span>
              <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">
                底层复用 Agentied 1:1 透明底座
              </span>
            </div>
            <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
              一把 Key 跑全模型 · 1:1 透明直算无隐藏倍率 · 可配自动备线（Agentied 主力 / Odys 高稳备线一键切换）。
            </p>
          </button>
        </div>

        {/* Mode A: Arbitrary Third-Party Station Form */}
        {mode === "custom" ? (
          <div className="mt-4 space-y-4 rounded-xl border border-slate-200/80 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-950/40">
            {vault.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200/70 pb-3 dark:border-slate-800">
                <span className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400">
                  从本机 Vault 快捷带入：
                </span>
                {vault.slice(0, 8).map((v) => (
                  <button
                    key={v.domain}
                    type="button"
                    onClick={() => {
                      setCustomBaseUrl(v.baseUrl || `https://${v.domain}`);
                      setStationName(v.name || v.domain);
                      const firstKey = v.keys?.[0]?.apiKey || v.apiKey || "";
                      if (firstKey) setApiKey(firstKey);
                      if (v.model) {
                        setRawModelName(v.model);
                        setCanonicalModel("");
                      }
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 transition hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    {v.name || v.domain}
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              <div className="min-w-0">
                <label className="mb-1 flex items-center justify-between gap-2 text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                  <span>中转站 Base URL</span>
                  <span className="font-mono text-[11px] font-normal text-slate-400">
                    带不带 /v1 都会自动适配
                  </span>
                </label>
                <input
                  type="text"
                  value={customBaseUrl}
                  onChange={(e) => setCustomBaseUrl(e.target.value)}
                  placeholder="例如：https://api.example.com（或粘贴带 /v1 的地址）"
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-[12.5px] text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
                <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="truncate">
                    Anthropic 根路径：<strong className="text-slate-700 dark:text-slate-200">{urlInfo.origin}</strong>
                  </span>
                  <span className="text-slate-300 dark:text-slate-700">|</span>
                  <span className="truncate">
                    OpenAI 路径：<strong className="text-slate-700 dark:text-slate-200">{urlInfo.v1Url}</strong>
                  </span>
                </div>
              </div>

              <div className="min-w-0">
                <label className="mb-1 flex items-center justify-between gap-2 text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                  <span>原始模型调用名（rawModelName）</span>
                  {canonicalModel && (
                    <span className="font-mono text-[11px] font-normal text-slate-500 dark:text-slate-400">
                      标准名：{canonicalModel}
                    </span>
                  )}
                </label>
                <input
                  type="text"
                  value={rawModelName}
                  onChange={(e) => setRawModelName(e.target.value)}
                  placeholder="例如：deepseek-v3.2 或 deepseek-ai/DeepSeek-V3.2"
                  className={`w-full rounded-xl border bg-white px-3 py-2 font-mono text-[12.5px] text-slate-900 outline-none focus:ring-2 dark:bg-slate-900 dark:text-white ${
                    aliasMismatch
                      ? "border-amber-400 focus:border-amber-500 focus:ring-amber-500/20 dark:border-amber-600"
                      : "border-slate-200 focus:border-blue-500 focus:ring-blue-500/15 dark:border-slate-700"
                  }`}
                />
                {aliasMismatch ? (
                  <div className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50/90 px-2.5 py-1.5 text-[11.5px] text-amber-900 dark:border-amber-800/80 dark:bg-amber-950/45 dark:text-amber-200">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <span className="break-all">
                      <strong>原始模型名与标准名不同（防 404）：</strong>标准名{" "}
                      <code className="font-mono font-semibold">{canonicalModel}</code> → 该站真实调用名{" "}
                      <code className="font-mono font-semibold">{rawModelName}</code>，下方所有配置已自动采用真实调用名。
                    </span>
                  </div>
                ) : looksNamespacedAlias ? (
                  <p className="mt-1.5 text-[11.5px] text-amber-700 dark:text-amber-300">
                    检测到模型名含厂商或分组前缀（/ 或 :），下方所有片段已按原样精确保留。
                  </p>
                ) : (
                  <p className="mt-1.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                    请填对方模型广场显示的精确 ID；支持点下方常用模型快速切换。
                  </p>
                )}
              </div>

              <div className="min-w-0">
                <label className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                  <span className="inline-flex items-center gap-1">
                    <KeyRound className="h-3.5 w-3.5 text-slate-400" />
                    API Key（选填）
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                    <ShieldCheck className="h-3 w-3 shrink-0" />
                    仅在你的浏览器本机内存拼接，绝不上传服务器
                  </span>
                </label>
                <div className="relative">
                  <input
                    type={showKey ? "text" : "password"}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="sk-...（可留空，先用占位符生成模板）"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full rounded-xl border border-slate-200 bg-white py-2 pr-10 pl-3 font-mono text-[12.5px] text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
                  >
                    {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="min-w-0">
                <label className="mb-1 flex items-center justify-between gap-2 text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                  <span>站点备注名称（选填）</span>
                  <span className="text-[11px] font-normal text-slate-400">用于 TOML / Cherry 模板标识</span>
                </label>
                <input
                  type="text"
                  value={stationName}
                  onChange={(e) => setStationName(e.target.value)}
                  placeholder="例如：XX 中转站"
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
            </div>

            {/* Popular Model Presets */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11.5px] font-semibold text-slate-500 dark:text-slate-400">常用模型快选：</span>
              {MODEL_PRESETS.map((mp) => {
                const active = rawModelName.trim() === mp.id;
                return (
                  <button
                    key={mp.id}
                    type="button"
                    onClick={() => {
                      setRawModelName(mp.id);
                      setCanonicalModel(mp.id);
                    }}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-mono text-[11.5px] transition ${
                      active
                        ? "border-blue-500 bg-blue-600 font-semibold text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    {mp.label}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          /* Mode B: RelayPrice One-Key (Agentied 1:1 Transparent Base + Odys Backup Toggle) */
          <div className="mt-4 space-y-4 rounded-xl border border-emerald-200/80 bg-emerald-50/35 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2 text-[13px] font-semibold text-emerald-900 dark:text-emerald-200">
                <Server className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                一把 Key 跑全模型 · 1:1 透明直算无隐藏倍率 · 可配自动备线
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {activeOneKeyRoute.protocols.map((p) => (
                  <span
                    key={p}
                    className="rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-medium text-emerald-800 ring-1 ring-emerald-200 dark:bg-slate-900/80 dark:text-emerald-300 dark:ring-emerald-900"
                  >
                    ✓ {p}
                  </span>
                ))}
              </div>
            </div>

            {/* Agentied Primary vs Odys Backup Toggle */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {ONEKEY_ROUTES.map((route) => {
                const active = oneKeyRouteId === route.id;
                return (
                  <button
                    key={route.id}
                    type="button"
                    onClick={() => setOneKeyRouteId(route.id)}
                    className={`rounded-xl border p-3.5 text-left transition ${
                      active
                        ? "border-emerald-500 bg-white ring-1 ring-emerald-500/30 dark:border-emerald-500 dark:bg-slate-900"
                        : "border-slate-200 bg-white/70 hover:border-emerald-300 dark:border-slate-800 dark:bg-slate-900/50"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-[13px] font-bold text-slate-900 dark:text-white">{route.name}</span>
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300">
                        {route.roleBadge}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[12px] font-medium text-blue-600 dark:text-blue-400">
                      {route.baseUrl}
                    </div>
                    <p className="mt-1 text-[11.5px] leading-snug text-slate-500 dark:text-slate-400">{route.note}</p>
                  </button>
                );
              })}
            </div>

            {/* Model + Local Key inputs for One-Key Mode */}
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              <div className="min-w-0">
                <label className="mb-1 block text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                  目标模型 ID（One-Key 标准调用名）
                </label>
                <input
                  type="text"
                  value={rawModelName}
                  onChange={(e) => {
                    setRawModelName(e.target.value);
                    setCanonicalModel(e.target.value);
                  }}
                  placeholder="deepseek-v4.1-flash"
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-[12.5px] text-slate-900 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
                {looksNamespacedAlias && (
                  <p className="mt-1.5 text-[11.5px] text-amber-700 dark:text-amber-300">
                    检测到第三方厂商前缀（/ 或 :）；One-Key 标准模型名无需前缀，可直接点下方快选芯片切换。
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {MODEL_PRESETS.map((mp) => {
                    const active = rawModelName.trim() === mp.id;
                    return (
                      <button
                        key={mp.id}
                        type="button"
                        onClick={() => {
                          setRawModelName(mp.id);
                          setCanonicalModel(mp.id);
                        }}
                        className={`rounded-lg border px-2 py-0.5 font-mono text-[11px] transition ${
                          active
                            ? "border-emerald-600 bg-emerald-600 font-semibold text-white"
                            : "border-slate-200 bg-white text-slate-700 hover:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                        }`}
                      >
                        {mp.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="min-w-0">
                <label className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                  <span className="inline-flex items-center gap-1">
                    <KeyRound className="h-3.5 w-3.5 text-slate-400" />
                    你的 One-Key API Key（选填）
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                    <ShieldCheck className="h-3 w-3 shrink-0" />
                    仅在你的浏览器本机内存拼接，绝不上传服务器
                  </span>
                </label>
                <div className="relative">
                  <input
                    type={showKey ? "text" : "password"}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="sk-...（可留空，先复制模板再替换）"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full rounded-xl border border-slate-200 bg-white py-2 pr-10 pl-3 font-mono text-[12.5px] text-slate-900 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
                  >
                    {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-1.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  Anthropic 根路径：{urlInfo.origin} · OpenAI /v1：{urlInfo.v1Url}
                </p>
              </div>
            </div>

            {/* Direct Links + Equal-Weight Link Back to Full Market */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-emerald-200/70 pt-3 dark:border-emerald-900/60">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href="/one-key"
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[12px] font-semibold text-white transition hover:bg-emerald-700"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  查看 One-Key 透明价与架构
                </Link>
                <a
                  href={activeOneKeyOutboundUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-[12px] font-semibold text-emerald-800 transition hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
                >
                  前往 {oneKeyRouteId === "odys" ? "Odys API" : "Agentied API"} 获取 Key
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
                <Link
                  href={`/playground?model=${encodeURIComponent(effectiveModel)}`}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-700 transition hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <FlaskConical className="h-3.5 w-3.5 text-indigo-500" />
                  先去免费沙盒实测
                </Link>
              </div>

              <Link
                href="/"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-800 transition hover:border-blue-500 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Scale className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                去全市场比价（第三方同尺排名）
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        )}
      </section>

      {/* Step 2: 6 Client Tabs + Copyable Snippets */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs sm:p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-blue-600 text-[12px] font-bold text-white">
              2
            </span>
            <h2 className="text-[15.5px] font-bold text-slate-900 dark:text-white">
              选择客户端，10 秒一键复制实战配置
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-slate-500 dark:text-slate-400">
            <span>当前目标：</span>
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-800 dark:bg-slate-800 dark:text-slate-200">
              {providerDisplayName}
            </code>
            <span>·</span>
            <code className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
              {effectiveModel}
            </code>
          </div>
        </div>

        {/* 6 Responsive Client Tabs */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {CLIENT_TABS.map((tab) => {
            const active = clientTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setClientTab(tab.id)}
                className={`flex min-w-0 flex-col items-start gap-0.5 rounded-xl border px-3 py-2.5 text-left transition ${
                  active
                    ? "border-blue-600 bg-blue-600 text-white shadow-xs"
                    : "border-slate-200 bg-slate-50/80 text-slate-700 hover:border-blue-300 hover:bg-white dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-200 dark:hover:border-slate-700"
                }`}
              >
                <div className="flex w-full items-center justify-between gap-1">
                  <span className="truncate text-[13px] font-bold">{tab.label}</span>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      active
                        ? "bg-white/20 text-white"
                        : "bg-slate-200/80 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {tab.protoTag}
                  </span>
                </div>
                <span
                  className={`w-full truncate font-mono text-[10.5px] ${
                    active ? "text-blue-100" : "text-slate-400 dark:text-slate-500"
                  }`}
                >
                  {tab.sub}
                </span>
              </button>
            );
          })}
        </div>

        {/* Dynamic Warnings (Placeholder URL / Protocol Mismatch) */}
        <div className="mt-4 space-y-2.5">
          {mode === "custom" && urlInfo.isPlaceholder && (
            <div className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[12px] text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-500" />
              <span>
                你尚未填写第三方中转站域名，以下配置暂用占位符{" "}
                <code className="font-mono font-semibold text-slate-800 dark:text-slate-100">
                  https://your-relay-station.com
                </code>
                ；在上方输入框粘贴真实 Base URL 后，所有片段将实时同步替换。
              </span>
            </div>
          )}

          {protocolWarning && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50/90 px-3.5 py-3 text-[12.5px] text-amber-950 dark:border-amber-800 dark:bg-amber-950/45 dark:text-amber-200">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="min-w-0 space-y-0.5">
                <div className="font-bold">{protocolWarning.title}</div>
                <p className="text-[12px] leading-relaxed opacity-90">{protocolWarning.detail}</p>
              </div>
            </div>
          )}
        </div>

        {/* Active Client Tab Content */}
        <div className="mt-4 space-y-4">
          {/* TAB 1: Claude Code */}
          {clientTab === "claude_code" && (
            <div className="space-y-3.5">
              <CodeSnippetCard
                id="claude_json"
                title="~/.claude/settings.json"
                badge="推荐持久化 · 全平台通用"
                code={snippets.claudeJson}
                accent="emerald"
                copiedId={copiedId}
                onCopy={triggerCopy}
              />

              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <CodeSnippetCard
                  id="claude_bash"
                  title="macOS / Linux 一键临时启动"
                  badge="bash / zsh"
                  code={snippets.claudeBash}
                  accent="sky"
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
                <CodeSnippetCard
                  id="claude_ps"
                  title="Windows 一键临时启动"
                  badge="PowerShell"
                  code={snippets.claudePs}
                  accent="amber"
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
              </div>

              <div className="rounded-xl border border-amber-200/90 bg-amber-50/75 p-4 text-[12.5px] text-amber-950 dark:border-amber-900/70 dark:bg-amber-950/35 dark:text-amber-100">
                <div className="mb-2 flex items-center gap-1.5 font-bold">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  Claude Code 高频避坑指南（ANTHROPIC_BASE_URL 与 Prompt Cache）
                </div>
                <ul className="list-disc space-y-1.5 pl-5 text-[12px] leading-relaxed">
                  <li>
                    <strong>末尾不要加 <code className="font-mono">/v1</code>：</strong>
                    Anthropic SDK 会自动拼接 <code className="font-mono">/v1/messages</code>。应填{" "}
                    <code className="rounded bg-amber-100 px-1 font-mono dark:bg-amber-900/60">{urlInfo.origin}</code>
                    ，若误填为 <code className="font-mono line-through">{urlInfo.v1Url}</code> 会变成{" "}
                    <code className="font-mono">/v1/v1/messages</code> 导致 404。
                  </li>
                  <li>
                    <strong>必须支持 Anthropic Messages 协议：</strong>
                    仅提供 OpenAI Chat 接口的中转站无法直连 Claude Code，会报协议不支持或工具调用异常。
                  </li>
                  <li>
                    <strong>Prompt Cache（提示词缓存）核验：</strong>
                    Claude Code 多轮上下文高度依赖 <code className="font-mono">cache_control</code>（命中后输入费用可降 80–90%）。首跑后建议执行{" "}
                    <code className="font-mono">/cost</code> 并核对中转站消费日志里的{" "}
                    <code className="font-mono">cache_read_input_tokens</code>，防止站点未透传缓存导致账单翻 3–5 倍。
                  </li>
                </ul>
              </div>
            </div>
          )}

          {/* TAB 2: Cherry Studio */}
          {clientTab === "cherry_studio" && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <CopyFieldCard
                  id="cherry_host"
                  step="1"
                  label="接口地址（API 地址）"
                  value={urlInfo.origin}
                  hint="Cherry Studio 默认会自动补全 /v1/chat/completions；下方可直接复制带 /v1 或 # 强制地址。"
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                  extraCopies={[
                    { id: "cherry_v1", label: "复制带 /v1", value: urlInfo.v1Url },
                    { id: "cherry_hash", label: "强制不补全 (#)", value: `${urlInfo.v1Url}#` },
                  ]}
                />
                <CopyFieldCard
                  id="cherry_key"
                  step="2"
                  label="API 密钥（API Key）"
                  value={displayKey}
                  displayValue={maskedDisplayKey}
                  hint={hasRealKey ? "点击复制会直接复制你的明文 Key（仅在本地内存）。" : "可先去对应站点控制台创建令牌后粘贴。"}
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
                <CopyFieldCard
                  id="cherry_model"
                  step="3"
                  label="模型 ID（精确原始名）"
                  value={effectiveModel}
                  highlightTone={aliasMismatch ? "amber" : "default"}
                  hint={
                    aliasMismatch
                      ? `已采用该站原始调用名（标准名 ${canonicalModel}），避免手动添加报 404。`
                      : "在 Cherry Studio 服务商页面点击「+ 添加」直接粘贴此模型 ID。"
                  }
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
              </div>

              <div className="rounded-xl border border-blue-200/80 bg-blue-50/70 p-4 text-[12.5px] text-blue-950 dark:border-blue-900/70 dark:bg-blue-950/35 dark:text-blue-100">
                <div className="mb-1.5 flex items-center gap-1.5 font-bold">
                  <Info className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
                  Cherry Studio「是否带 /v1」防坑提示与 3 步录入
                </div>
                <ol className="list-decimal space-y-1 pl-5 text-[12px] leading-relaxed">
                  <li>
                    打开 Cherry Studio → <strong>设置 → 模型服务 → 添加自定义服务商</strong>（选 OpenAI 兼容；若仅跑 Claude 原生可选 Anthropic）。
                  </li>
                  <li>
                    粘贴上方 <strong>API 地址</strong> 与 <strong>API 密钥</strong>：紧盯输入框下方灰色的<strong>预览请求地址</strong>——若预览已自动拼出{" "}
                    <code className="font-mono">/v1/chat/completions</code>，则不要手写 <code className="font-mono">/v1</code>；若对方路径特殊需禁止自动补全，在末尾加{" "}
                    <code className="font-mono">#</code>（如 <code className="font-mono">{urlInfo.v1Url}#</code>）。
                  </li>
                  <li>
                    点击「管理 / 添加」录入精确模型 ID <code className="font-mono font-semibold">{effectiveModel}</code>，点「检查」显示绿色对勾即完成。
                  </li>
                </ol>
              </div>

              <CodeSnippetCard
                id="cherry_json"
                title="Cherry Studio 自定义服务商 JSON 导入 / 团队共享模板"
                badge="JSON 模板"
                code={snippets.cherryJson}
                accent="emerald"
                copiedId={copiedId}
                onCopy={triggerCopy}
              />
            </div>
          )}

          {/* TAB 3: Cursor */}
          {clientTab === "cursor" && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <CopyFieldCard
                  id="cursor_url"
                  step="1"
                  label="Override OpenAI Base URL"
                  value={urlInfo.v1Url}
                  hint="Cursor 必须填写带 /v1 的完整兼容地址。"
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
                <CopyFieldCard
                  id="cursor_key"
                  step="2"
                  label="OpenAI API Key"
                  value={displayKey}
                  displayValue={maskedDisplayKey}
                  hint="填入 Settings → Models → API Keys → OpenAI API Key。"
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
                <CopyFieldCard
                  id="cursor_model"
                  step="3"
                  label="+ Add Model 精确模型名"
                  value={effectiveModel}
                  highlightTone={aliasMismatch ? "amber" : "default"}
                  hint={
                    aliasMismatch
                      ? `标准名 ${canonicalModel} → 必须填对方站原始名 ${effectiveModel}。`
                      : "点 + Add Model 粘入并打开该模型开关。"
                  }
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
              </div>

              {/* Interactive Checklist for Turning Off Conflicting Built-in Models */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/75 p-4 dark:border-slate-800 dark:bg-slate-950/50">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[13px] font-bold text-slate-900 dark:text-white">
                    <CheckCircle2 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    Cursor 避坑勾选清单（关闭冲突内置模型，避免 Verify 误报错）
                  </span>
                  <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                    已完成 {Object.values(cursorChecks).filter(Boolean).length}/{CURSOR_CHECKLIST_ITEMS.length}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {CURSOR_CHECKLIST_ITEMS.map((item) => {
                    const checked = Boolean(cursorChecks[item.id]);
                    return (
                      <label
                        key={item.id}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition ${
                          checked
                            ? "border-emerald-300 bg-emerald-50/60 dark:border-emerald-900 dark:bg-emerald-950/30"
                            : "border-slate-200 bg-white hover:border-blue-300 dark:border-slate-800 dark:bg-slate-900"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setCursorChecks((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                          }
                          className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                        <div className="min-w-0 space-y-0.5">
                          <div
                            className={`text-[12.5px] font-semibold ${
                              checked
                                ? "text-emerald-800 line-through dark:text-emerald-300"
                                : "text-slate-900 dark:text-white"
                            }`}
                          >
                            {item.title}
                          </div>
                          <p className="text-[11.5px] leading-snug text-slate-500 dark:text-slate-400">
                            {item.detail}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <CodeSnippetCard
                id="cursor_summary"
                title="Cursor 完整参数速查清单（可一键发给同事）"
                badge="步骤文本"
                code={snippets.cursorSummary}
                accent="sky"
                copiedId={copiedId}
                onCopy={triggerCopy}
              />
            </div>
          )}

          {/* TAB 4: Cline / Roo Code */}
          {clientTab === "cline_roo" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/80 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/50">
                <span className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
                  选择 Cline / Roo Code 中的 API Provider：
                </span>
                <div className="inline-flex rounded-lg bg-slate-200/80 p-0.5 dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() => setClineProvider("openai")}
                    className={`rounded-md px-3 py-1 text-[12px] font-semibold transition ${
                      clineProvider === "openai"
                        ? "bg-white text-blue-700 shadow-xs dark:bg-slate-900 dark:text-blue-300"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-400"
                    }`}
                  >
                    OpenAI Compatible（全模型通用）
                  </button>
                  <button
                    type="button"
                    onClick={() => setClineProvider("anthropic")}
                    className={`rounded-md px-3 py-1 text-[12px] font-semibold transition ${
                      clineProvider === "anthropic"
                        ? "bg-white text-emerald-700 shadow-xs dark:bg-slate-900 dark:text-emerald-300"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-400"
                    }`}
                  >
                    Anthropic（Claude 原生缓存）
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <CopyFieldCard
                  id="cline_url"
                  step="1"
                  label={clineProvider === "anthropic" ? "Use custom base URL（不带 /v1）" : "Base URL（带 /v1）"}
                  value={snippets.clineBaseUrl}
                  hint={
                    clineProvider === "anthropic"
                      ? "勾选 Use custom base URL 后填根域名，不要手加 /v1。"
                      : "OpenAI Compatible 模式下填完整 /v1 地址。"
                  }
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
                <CopyFieldCard
                  id="cline_key"
                  step="2"
                  label="API Key"
                  value={displayKey}
                  displayValue={maskedDisplayKey}
                  hint="粘贴到 Cline / Roo Code 对应 API Key 输入框。"
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
                <CopyFieldCard
                  id="cline_model"
                  step="3"
                  label="Custom Model ID"
                  value={effectiveModel}
                  highlightTone={aliasMismatch ? "amber" : "default"}
                  hint={
                    aliasMismatch
                      ? `标准名 ${canonicalModel} → 请粘贴对方原始模型名 ${effectiveModel}。`
                      : "手动填写精确模型 ID，不要依赖下拉框旧列表。"
                  }
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
              </div>

              <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/70 p-4 text-[12.5px] text-indigo-950 dark:border-indigo-900/70 dark:bg-indigo-950/35 dark:text-indigo-100">
                <div className="mb-1.5 flex items-center gap-1.5 font-bold">
                  <Layers className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                  Prompt Caching（提示词缓存）勾选与工具调用避坑指引
                </div>
                <ul className="list-disc space-y-1.5 pl-5 text-[12px] leading-relaxed">
                  <li>
                    <strong>Anthropic 模式：</strong>直接勾选 <code className="font-mono">Use custom base URL</code>（填{" "}
                    <code className="font-mono">{urlInfo.origin}</code>）并确认开启{" "}
                    <code className="font-mono">Enable Prompt Caching</code>，Claude 系列长代码库任务成本可省 60–85%。
                  </li>
                  <li>
                    <strong>OpenAI Compatible 模式：</strong>展开下方{" "}
                    <code className="font-mono">Model Configuration</code>，仅在确认该中转站透传缓存时勾选{" "}
                    <code className="font-mono">Supports prompt cache</code>，纯文本模型（如 DeepSeek）请取消勾选{" "}
                    <code className="font-mono">Supports images</code> 以免发送截图触发 400 报错。
                  </li>
                  <li>
                    <strong>空回复排坑：</strong>若工具调用偶发「返回完成但无内容」，往往是对方 Chat 转发吞掉了 tool_calls，建议切换支持 Anthropic 原生或 Responses 协议的线路。
                  </li>
                </ul>
              </div>

              <CodeSnippetCard
                id="cline_json"
                title={`Cline / Roo Code 配置参数模板 (${clineProvider === "anthropic" ? "Anthropic" : "OpenAI Compatible"})`}
                badge="JSON 参考"
                code={snippets.clineJson}
                accent="violet"
                copiedId={copiedId}
                onCopy={triggerCopy}
              />
            </div>
          )}

          {/* TAB 5: Codex CLI */}
          {clientTab === "codex_cli" && (
            <div className="space-y-3.5">
              <CodeSnippetCard
                id="codex_toml"
                title="~/.codex/config.toml"
                badge="Codex CLI 主配置"
                code={snippets.codexToml}
                accent="emerald"
                copiedId={copiedId}
                onCopy={triggerCopy}
              />

              <div className="rounded-xl border border-amber-300/90 bg-amber-50/85 p-4 text-[12.5px] text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/40 dark:text-amber-100">
                <div className="mb-1.5 flex items-center gap-1.5 font-bold">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  重要提示：wire_api = &quot;responses&quot; 要求站点原生支持 Responses API！
                </div>
                <p className="text-[12px] leading-relaxed">
                  新版 Codex CLI 通过 <code className="font-mono font-semibold">/v1/responses</code> 进行推理与工具调用。
                  如果目标中转站<strong>只支持旧版 Chat Completions (<code className="font-mono">/v1/chat/completions</code>)</strong>，使用{" "}
                  <code className="font-mono">wire_api = &quot;responses&quot;</code> 会直接报{" "}
                  <code className="font-mono">404 / 400 unsupported</code> 或无输出。
                  建议先在行情页核对「Responses」协议标签，或直接运行下方 3 秒 <code className="font-mono">curl</code> 探活命令确认通过后再上生产。
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <CodeSnippetCard
                  id="codex_bash"
                  title="macOS / Linux 启动 Codex CLI"
                  badge="bash / zsh"
                  code={snippets.codexBash}
                  accent="sky"
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
                <CodeSnippetCard
                  id="codex_ps"
                  title="Windows 启动 Codex CLI"
                  badge="PowerShell"
                  code={snippets.codexPs}
                  accent="amber"
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
              </div>

              <CodeSnippetCard
                id="codex_probe"
                title="3 秒验证该中转站是否真实支持 /v1/responses（防踩坑探活）"
                badge="curl 探活"
                code={snippets.codexProbeCurl}
                accent="violet"
                copiedId={copiedId}
                onCopy={triggerCopy}
              />
            </div>
          )}

          {/* TAB 6: OpenClaw / OpenAI SDK */}
          {clientTab === "openclaw_sdk" && (
            <div className="space-y-3.5">
              <CodeSnippetCard
                id="sdk_env"
                title=".env（OpenClaw / LangChain / 通用项目直接加载）"
                badge=".env"
                code={snippets.dotEnv}
                accent="emerald"
                copiedId={copiedId}
                onCopy={triggerCopy}
              />

              <CodeSnippetCard
                id="sdk_python"
                title="Python openai SDK 最小联通与模型回显验真脚本"
                badge="Python"
                code={snippets.pySdk}
                accent="sky"
                copiedId={copiedId}
                onCopy={triggerCopy}
              />

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
                    Node.js / TypeScript 验真片段：
                  </span>
                  <div className="inline-flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
                    <button
                      type="button"
                      onClick={() => setNodeSnippetMode("fetch")}
                      className={`rounded-md px-2.5 py-1 text-[11.5px] font-semibold transition ${
                        nodeSnippetMode === "fetch"
                          ? "bg-white text-blue-700 shadow-xs dark:bg-slate-900 dark:text-blue-300"
                          : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                      }`}
                    >
                      原生 fetch（零依赖）
                    </button>
                    <button
                      type="button"
                      onClick={() => setNodeSnippetMode("sdk")}
                      className={`rounded-md px-2.5 py-1 text-[11.5px] font-semibold transition ${
                        nodeSnippetMode === "sdk"
                          ? "bg-white text-blue-700 shadow-xs dark:bg-slate-900 dark:text-blue-300"
                          : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                      }`}
                    >
                      OpenAI Node SDK
                    </button>
                  </div>
                </div>
                <CodeSnippetCard
                  id={nodeSnippetMode === "fetch" ? "sdk_node_fetch" : "sdk_node_sdk"}
                  title={
                    nodeSnippetMode === "fetch"
                      ? "Node.js 18+ 原生 fetch 验真（打印延迟 / 真实返回模型名 / Usage）"
                      : "Node.js OpenAI SDK 最小联通验真"
                  }
                  badge="Node.js / ESM"
                  code={nodeSnippetMode === "fetch" ? snippets.nodeFetch : snippets.nodeSdk}
                  accent="amber"
                  copiedId={copiedId}
                  onCopy={triggerCopy}
                />
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/75 px-4 py-3 text-[12px] text-slate-600 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-300">
                <strong className="text-slate-900 dark:text-white">OpenClaw 接入小贴士：</strong>
                在 OpenClaw 自定义 OpenAI Compatible Provider 中，将 <code className="font-mono">baseUrl</code> 设为{" "}
                <code className="font-mono font-semibold text-blue-700 dark:text-blue-300">{urlInfo.v1Url}</code>、模型 ID 填{" "}
                <code className="font-mono font-semibold text-blue-700 dark:text-blue-300">{effectiveModel}</code>；建议首跑时留意脚本输出的{" "}
                <code className="font-mono">Returned Model</code>，核对是否存在暗中降级或模型替换。
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Step 3: Protocol & Alias Pitfall Checklist (Opus Blind Spots #1, #2, #5) */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs sm:p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-amber-500 text-[12px] font-bold text-white">
              !
            </span>
            <h2 className="text-[15.5px] font-bold text-slate-900 dark:text-white">
              协议与别名防坑自检清单（90% 的 404 / 403 / 暗涨都在这 4 条）
            </h2>
          </div>
          <Link
            href="/governance"
            className="text-[12px] font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            查看平台独立评测准则 →
          </Link>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {PITFALL_CHECKLIST.map((item) => {
            const badgeCls =
              item.tone === "amber"
                ? "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300"
                : item.tone === "blue"
                  ? "bg-blue-100 text-blue-800 dark:bg-blue-950/70 dark:text-blue-300"
                  : item.tone === "indigo"
                    ? "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-300"
                    : "bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300";

            return (
              <div
                key={item.num}
                className="min-w-0 rounded-xl border border-slate-200/90 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-950/45"
              >
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                    <span className="mr-1.5 text-blue-600 dark:text-blue-400">{item.num}</span>
                    {item.title}
                  </h3>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${badgeCls}`}>
                    {item.tag}
                  </span>
                </div>
                <p className="text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">{item.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Equal-Weight Bottom Dual-Exit Strip */}
      <section className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="space-y-1">
            <div className="text-[14px] font-bold text-slate-900 dark:text-white">
              想对比全网更多第三方低价站？
            </div>
            <p className="text-[12.5px] text-slate-500 dark:text-slate-400">
              所有实时价格、起充门槛、原始模型名与协议支持度对未注册用户永久免费开放，选好任意站点零阻拦直接配置。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-[12.5px] font-semibold text-white transition hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
            >
              <Scale className="h-3.5 w-3.5" />
              去全市场比价
            </Link>
            <Link
              href={`/playground?model=${encodeURIComponent(canonicalModel || effectiveModel)}`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-[12.5px] font-semibold text-slate-700 transition hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <FlaskConical className="h-3.5 w-3.5 text-indigo-500" />
              去免注册沙盒并排测速
            </Link>
          </div>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-2xl border border-emerald-200/90 bg-emerald-50/40 p-4 shadow-xs dark:border-emerald-900/60 dark:bg-emerald-950/20">
          <div className="space-y-1">
            <div className="text-[14px] font-bold text-slate-900 dark:text-white">
              不想逐站注册、各充 ¥10 反复换 Key？
            </div>
            <p className="text-[12.5px] text-slate-600 dark:text-slate-400">
              RelayPrice One-Key 底层复用 Agentied 1:1 透明底座 + Odys 备线，一把 Key 跑全模型；1–20 人团队另支持统一账单与增值税专票。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/one-key"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-[12.5px] font-semibold text-white transition hover:bg-emerald-700"
            >
              <Sparkles className="h-3.5 w-3.5" />
              了解 RelayPrice One-Key
            </Link>
            <Link
              href="/sla"
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3.5 py-2 text-[12.5px] font-semibold text-emerald-800 transition hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
            >
              团队统一账单与开票
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
