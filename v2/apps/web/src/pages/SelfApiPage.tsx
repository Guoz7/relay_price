import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import {
  ArrowRight,
  Building2,
  Check,
  Code2,
  Copy,
  FileCheck2,
  LogIn,
  Plus,
  RotateCcw,
  Search,
  Terminal,
} from "lucide-react";
import { ApiStatusPopover } from "../components/ApiStatusPopover";
import {
  GatewayConsolePanel,
  type GatewayConsoleHandle,
  type GatewayConsoleMeta,
  type SelfApiView,
} from "../components/GatewayConsolePanel";
import { ModelFamilyLogo } from "../components/ModelFamilyLogo";
import { SelfApiShell, type SelfApiRoomId } from "../components/SelfApiShell";
import { V3EmptyState, V3SegmentedControl } from "../components/V3Primitives";
import type { PreferredClientId } from "../lib/clientConfigTemplates";
import {
  copyTextHonestly,
  fetchGatewayCatalog,
  GatewayApiError,
  type GatewayCatalogModel,
  type GatewayModelFamily,
} from "../lib/gatewayClient";
import { appStore, useAppStore } from "../lib/store";
import { usePageSeo } from "../lib/usePageSeo";

type PriceUnit = "1M" | "1K";
type FamilyFilter = "all" | GatewayModelFamily;
type ToolShortcut = "all" | "claude_code" | "codex" | "cursor";
type SnippetLang = "curl" | "python" | "node" | "claude_code";

const PRIMARY_FAMILIES: readonly GatewayModelFamily[] = ["DeepSeek", "Claude", "GPT"];
const PUBLIC_API_BRAND = "官方自营 API";

const VALID_ROOMS = new Set<SelfApiRoomId>(["models", "docs", "keys", "recharge", "usage"]);

function parseRoomFromSearch(search: string): SelfApiRoomId | null {
  const params = new URLSearchParams(search);
  const raw = (params.get("tab") || "").trim().toLowerCase();
  if (raw === "wallet") return "recharge";
  if (raw === "logs") return "usage";
  if (raw === "quickstart") return "docs";
  if (VALID_ROOMS.has(raw as SelfApiRoomId)) return raw as SelfApiRoomId;
  return null;
}

function resolveFallbackOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null") {
    return window.location.origin;
  }
  return "https://agentied.work";
}

function normalizeProtocolLabel(proto: string): string {
  const key = proto.trim().toLowerCase();
  if (key === "chat") return "Chat";
  if (key === "messages") return "Messages";
  if (key === "responses") return "Responses";
  return proto;
}

function hasProtocol(model: GatewayCatalogModel, proto: string): boolean {
  const target = proto.toLowerCase();
  return model.protocols.some((p) => p.trim().toLowerCase() === target);
}

function formatModelPrice(cnyPerM: number, unit: PriceUnit): string {
  if (!Number.isFinite(cnyPerM)) return "—";
  const val = unit === "1K" ? cnyPerM / 1000 : cnyPerM;
  if (val === 0) return "¥0";
  if (unit === "1M") {
    if (val < 0.01) return `¥${val.toFixed(4).replace(/0+$/, "")}`;
    if (val < 1) return `¥${val.toFixed(3).replace(/0$/, "")}`;
    return `¥${val.toFixed(2)}`;
  }
  if (val < 0.001) return `¥${val.toFixed(6).replace(/0+$/, "")}`;
  return `¥${val.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
}

function formatContextWindow(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "—";
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number(m.toFixed(2))}M`;
  }
  if (tokens >= 1000) {
    return `${Math.round(tokens / 1000)}K`;
  }
  return String(tokens);
}

interface OfficialDiscountInfo {
  foldLabel: string;
  powerHint: string | null;
}

function computeOfficialDiscount(
  inputCnyPerM: number,
  officialInputCnyPerM: number | null,
  signedIn: boolean,
  walletBalanceCny: number | null,
): OfficialDiscountInfo | null {
  if (
    officialInputCnyPerM == null ||
    !Number.isFinite(officialInputCnyPerM) ||
    officialInputCnyPerM <= 0 ||
    !Number.isFinite(inputCnyPerM) ||
    inputCnyPerM <= 0 ||
    inputCnyPerM >= officialInputCnyPerM
  ) {
    return null;
  }
  const fold = (inputCnyPerM / officialInputCnyPerM) * 10;
  if (fold >= 9.95) return null;
  const foldLabel = fold < 0.1 ? "<0.1" : fold.toFixed(1);

  let powerHint: string | null = null;
  if (
    signedIn &&
    walletBalanceCny != null &&
    Number.isFinite(walletBalanceCny) &&
    walletBalanceCny >= 1
  ) {
    const equiv = Math.floor((walletBalanceCny * officialInputCnyPerM) / inputCnyPerM);
    if (equiv > Math.floor(walletBalanceCny)) {
      powerHint = `当前余额约抵官方 ¥${equiv.toLocaleString()}`;
    }
  } else {
    const equiv = Math.floor((10 * officialInputCnyPerM) / inputCnyPerM);
    if (equiv > 10) {
      powerHint = `¥10 约抵官方 ¥${equiv.toLocaleString()}`;
    }
  }

  return { foldLabel, powerHint };
}

function buildQuickSnippet(
  lang: SnippetLang,
  model: GatewayCatalogModel,
  baseUrl: string,
  anthropicBaseUrl: string,
  apiKey: string | null,
): string {
  const key = apiKey || "sk-你的API密钥";
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const cleanAnthropic = anthropicBaseUrl.replace(/\/+$/, "");
  const messagesOnly = hasProtocol(model, "messages") && !hasProtocol(model, "chat");

  if (lang === "claude_code") {
    return [
      `export ANTHROPIC_BASE_URL="${cleanAnthropic}"`,
      `export ANTHROPIC_AUTH_TOKEN="${key}"`,
      `claude --model "${model.id}"`,
    ].join("\n");
  }

  if (lang === "curl") {
    if (messagesOnly) {
      return [
        `curl ${cleanAnthropic}/v1/messages \\`,
        `  -H "Content-Type: application/json" \\`,
        `  -H "x-api-key: ${key}" \\`,
        `  -H "anthropic-version: 2023-06-01" \\`,
        `  -d '${JSON.stringify({
          model: model.id,
          max_tokens: 1024,
          messages: [{ role: "user", content: "Hello" }],
        })}'`,
      ].join("\n");
    }
    return [
      `curl ${cleanBase}/chat/completions \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -H "Authorization: Bearer ${key}" \\`,
      `  -d '${JSON.stringify({
        model: model.id,
        messages: [{ role: "user", content: "Hello" }],
      })}'`,
    ].join("\n");
  }

  if (lang === "python") {
    if (messagesOnly) {
      return [
        "import anthropic",
        "",
        "client = anthropic.Anthropic(",
        `    base_url="${cleanAnthropic}",`,
        `    api_key="${key}",`,
        ")",
        "msg = client.messages.create(",
        `    model="${model.id}",`,
        "    max_tokens=1024,",
        '    messages=[{"role": "user", "content": "Hello"}],',
        ")",
        "print(msg.content[0].text)",
      ].join("\n");
    }
    return [
      "from openai import OpenAI",
      "",
      "client = OpenAI(",
      `    base_url="${cleanBase}",`,
      `    api_key="${key}",`,
      ")",
      "resp = client.chat.completions.create(",
      `    model="${model.id}",`,
      '    messages=[{"role": "user", "content": "Hello"}],',
      ")",
      "print(resp.choices[0].message.content)",
    ].join("\n");
  }

  if (messagesOnly) {
    return [
      'import Anthropic from "@anthropic-ai/sdk";',
      "",
      "const client = new Anthropic({",
      `  baseURL: "${cleanAnthropic}",`,
      `  apiKey: "${key}",`,
      "});",
      "const msg = await client.messages.create({",
      `  model: "${model.id}",`,
      "  max_tokens: 1024,",
      '  messages: [{ role: "user", content: "Hello" }],',
      "});",
      "console.log(msg.content[0]);",
    ].join("\n");
  }

  return [
    'import OpenAI from "openai";',
    "",
    "const client = new OpenAI({",
    `  baseURL: "${cleanBase}",`,
    `  apiKey: "${key}",`,
    "});",
    "const resp = await client.chat.completions.create({",
    `  model: "${model.id}",`,
    '  messages: [{ role: "user", content: "Hello" }],',
    "});",
    "console.log(resp.choices[0].message.content);",
  ].join("\n");
}

function InlineCodeSnippet({
  model,
  baseUrl,
  anthropicBaseUrl,
  apiKey,
  initialLang,
}: {
  model: GatewayCatalogModel;
  baseUrl: string;
  anthropicBaseUrl: string;
  apiKey: string | null;
  initialLang: SnippetLang;
}) {
  const supportsMessages = hasProtocol(model, "messages");
  const tabs: ReadonlyArray<{ value: SnippetLang; label: string }> = useMemo(() => {
    const base: Array<{ value: SnippetLang; label: string }> = [
      { value: "curl", label: "cURL" },
      { value: "python", label: "Python" },
      { value: "node", label: "Node.js" },
    ];
    if (supportsMessages) {
      base.push({ value: "claude_code", label: "Claude Code" });
    }
    return base;
  }, [supportsMessages]);

  const [lang, setLang] = useState<SnippetLang>(() =>
    initialLang === "claude_code" && !supportsMessages ? "curl" : initialLang,
  );
  const [copyState, setCopyState] = useState<"idle" | "ok" | "fail">("idle");
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (lang === "claude_code" && !supportsMessages) {
      setLang("curl");
    }
  }, [lang, supportsMessages]);

  useEffect(() => {
    return () => window.clearTimeout(timerRef.current);
  }, []);

  useEffect(() => {
    setCopyState("idle");
  }, [lang, model.id, apiKey]);

  const code = useMemo(
    () => buildQuickSnippet(lang, model, baseUrl, anthropicBaseUrl, apiKey),
    [lang, model, baseUrl, anthropicBaseUrl, apiKey],
  );

  const handleCopyCode = async () => {
    window.clearTimeout(timerRef.current);
    const ok = await copyTextHonestly(code);
    setCopyState(ok ? "ok" : "fail");
    timerRef.current = window.setTimeout(() => setCopyState("idle"), 2200);
  };

  return (
    <div className="border-t border-slate-200/90 bg-slate-100/80 px-4 py-3 sm:px-5 dark:border-slate-800 dark:bg-slate-950/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <V3SegmentedControl<SnippetLang>
            ariaLabel="示例代码语言"
            value={lang}
            onChange={setLang}
            options={tabs}
          />
          {apiKey && (
            <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
              已自动填入刚创建的密钥，可直接运行
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void handleCopyCode()}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300/90 bg-white px-2.5 text-[11.5px] font-semibold text-slate-800 shadow-2xs hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          {copyState === "ok" ? (
            <Check className="h-3 w-3 text-emerald-600" />
          ) : (
            <Copy className="h-3 w-3 text-slate-500" />
          )}
          <span>
            {copyState === "ok" ? "已复制代码" : copyState === "fail" ? "复制失败，请手动复制" : "复制代码"}
          </span>
        </button>
      </div>
      <pre className="mt-2.5 overflow-x-auto rounded-lg border border-slate-800 bg-slate-900 px-3.5 py-3 font-mono text-[11.5px] leading-relaxed text-slate-100 shadow-inner">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const FALLBACK_DEFAULT_MODEL: GatewayCatalogModel = {
  id: "deepseek-v4.1-flash",
  displayName: "DeepSeek V4.1 Flash",
  family: "DeepSeek",
  description: "高性价比主力推理与代码模型",
  contextWindow: 1_000_000,
  inputCnyPerM: 0.088,
  outputCnyPerM: 0.35,
  cacheReadCnyPerM: 0.0023,
  officialInputCnyPerM: 1,
  protocols: ["chat", "responses"],
  sortOrder: 0,
};

const INITIAL_META: GatewayConsoleMeta = {
  keyCount: 0,
  keysLoaded: false,
  freeRemaining: null,
  freeDailyTotal: null,
  balanceCny: null,
  requestCount: null,
  walletFrozen: false,
  creatingKey: false,
};

export function SelfApiPage() {
  usePageSeo({
    title: "官方自营 API · 人民币 1:1 按量直连 | AI中转站比价",
    description:
      "AI中转站比价官方自营 API，共用当前比价网账号免重登，一把 Key 直连 DeepSeek、Claude、GPT 主力模型，人民币 1:1 结算，余额永不过期，报错零扣费。",
    canonicalPath: "/api",
  });

  const [, setLocation] = useLocation();
  const routeSearch = useSearch();
  const { authToken } = useAppStore();
  const signedIn = Boolean(authToken);
  const consoleRef = useRef<GatewayConsoleHandle>(null);

  const [activeRoom, setActiveRoom] = useState<SelfApiRoomId>(() => {
    if (typeof window === "undefined") return "models";
    return parseRoomFromSearch(window.location.search) ?? "models";
  });
  const [ephemeralKey, setEphemeralKey] = useState<string | null>(null);
  const [walletBalanceCny, setWalletBalanceCny] = useState<number | null>(null);
  const [consoleMeta, setConsoleMeta] = useState<GatewayConsoleMeta>(INITIAL_META);

  const [family, setFamily] = useState<FamilyFilter>("all");
  const [tool, setTool] = useState<ToolShortcut>("all");
  const [unit, setUnit] = useState<PriceUnit>("1M");
  const [query, setQuery] = useState("");
  const [expandedModelId, setExpandedModelId] = useState<string | null>(null);
  const [docsModelId, setDocsModelId] = useState<string>("");

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyFailedId, setCopyFailedId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const handledPayOrderRef = useRef<string | null>(null);

  useEffect(() => {
    if (!authToken) {
      setEphemeralKey(null);
      setWalletBalanceCny(null);
      setConsoleMeta(INITIAL_META);
    }
  }, [authToken]);

  const selectRoom = (next: SelfApiRoomId) => {
    setActiveRoom(next);
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    params.delete("action");
    if (next === "models") {
      params.delete("tab");
    } else {
      params.set("tab", next);
    }
    const qs = params.toString();
    setLocation(`/api${qs ? `?${qs}` : ""}`, { replace: true });
  };

  // Sync URL query params (?pay_order=..., ?action=recharge, ?tab=keys|recharge|usage|docs)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const rawSearch = routeSearch || window.location.search;
    const params = new URLSearchParams(rawSearch);
    const payOrder = (params.get("pay_order") || "").trim();
    const action = (params.get("action") || "").trim().toLowerCase();
    const roomFromUrl = parseRoomFromSearch(rawSearch);

    if (payOrder) {
      setActiveRoom("recharge");
      if (!authToken || handledPayOrderRef.current === payOrder) return;
      handledPayOrderRef.current = payOrder;
      params.delete("pay_order");
      params.set("tab", "recharge");
      const nextSearch = params.toString();
      setLocation(`/api${nextSearch ? `?${nextSearch}` : ""}`, { replace: true });
      consoleRef.current?.openRecharge("online", payOrder);
      return;
    }

    if (action === "recharge") {
      params.delete("action");
      params.set("tab", "recharge");
      const nextSearch = params.toString();
      setLocation(`/api${nextSearch ? `?${nextSearch}` : ""}`, { replace: true });
      setActiveRoom("recharge");
      if (!authToken) {
        appStore.openAuthGate("登录后即可在线充值或兑换自营 API 额度", "login");
      } else {
        consoleRef.current?.openRecharge();
      }
      return;
    }

    if (roomFromUrl) {
      setActiveRoom(roomFromUrl);
    }
  }, [authToken, routeSearch, setLocation]);

  useEffect(() => {
    return () => window.clearTimeout(copyTimerRef.current);
  }, []);

  const catalogQ = useQuery({
    queryKey: ["gateway", "catalog"],
    queryFn: fetchGatewayCatalog,
    staleTime: 60_000,
    retry: 1,
  });

  const catalog = catalogQ.data;
  const fallbackOrigin = resolveFallbackOrigin();
  const brandName = PUBLIC_API_BRAND;
  const baseUrl = (catalog?.baseUrl || `${fallbackOrigin}/v1`).replace(/\/+$/, "");
  const anthropicBaseUrl = (catalog?.anthropicBaseUrl || fallbackOrigin).replace(/\/+$/, "");

  const allModels = useMemo(() => {
    const raw = catalog?.models ?? [];
    const map = new Map<string, GatewayCatalogModel>();
    for (const m of raw) {
      if (m.id && !map.has(m.id)) {
        map.set(m.id, m);
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id, "en"),
    );
  }, [catalog?.models]);

  const familyCounts = useMemo(() => {
    const counts = new Map<GatewayModelFamily, number>();
    for (const m of allModels) {
      counts.set(m.family, (counts.get(m.family) ?? 0) + 1);
    }
    return counts;
  }, [allModels]);

  const familyOptions = useMemo(() => {
    const opts: Array<{ value: FamilyFilter; label: string; count?: number }> = [
      { value: "all", label: "全部", count: allModels.length > 0 ? allModels.length : undefined },
    ];
    for (const fam of PRIMARY_FAMILIES) {
      const cnt = familyCounts.get(fam) ?? 0;
      if (cnt > 0) {
        opts.push({ value: fam, label: fam, count: cnt });
      }
    }
    for (const extra of ["Gemini", "Other"] as const) {
      const cnt = familyCounts.get(extra) ?? 0;
      if (cnt > 0) {
        opts.push({ value: extra, label: extra === "Other" ? "其他" : extra, count: cnt });
      }
    }
    return opts;
  }, [allModels.length, familyCounts]);

  const filteredModels = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return allModels.filter((m) => {
      if (family !== "all" && m.family !== family) return false;
      if (tool === "claude_code" && !hasProtocol(m, "messages") && m.family !== "Claude") return false;
      if (tool === "codex" && !hasProtocol(m, "responses") && m.family !== "GPT") return false;
      if (tool === "cursor" && !hasProtocol(m, "chat")) return false;
      if (needle) {
        const hay = `${m.id} ${m.displayName} ${m.family} ${m.description}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [allModels, family, tool, query]);

  const hasFilters = family !== "all" || tool !== "all" || query.trim().length > 0;
  const defaultModel = filteredModels[0] ?? allModels[0];
  const docsModel = useMemo(
    () => allModels.find((m) => m.id === docsModelId) ?? allModels[0] ?? FALLBACK_DEFAULT_MODEL,
    [allModels, docsModelId],
  );

  const handleCopy = async (id: string, value: string) => {
    window.clearTimeout(copyTimerRef.current);
    setCopyFailedId(null);
    const ok = await copyTextHonestly(value);
    if (ok) {
      setCopiedId(id);
    } else {
      setCopiedId(null);
      setCopyFailedId(id);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedId(null);
      setCopyFailedId(null);
    }, 2200);
  };

  const openModelConfig = (
    model?: GatewayCatalogModel,
    explicitKey?: string,
    forcedClient?: PreferredClientId,
  ) => {
    const target = model ?? defaultModel;
    const effectiveClient: PreferredClientId | undefined =
      forcedClient ??
      (tool === "claude_code"
        ? "claude_code"
        : tool === "codex"
          ? "codex"
          : tool === "cursor"
            ? "cursor"
            : undefined);
    const protocol: "openai" | "anthropic" =
      effectiveClient === "claude_code"
        ? "anthropic"
        : effectiveClient === "codex" || effectiveClient === "cursor"
          ? "openai"
          : target && hasProtocol(target, "messages")
            ? "anthropic"
            : "openai";
    appStore.openConfigGenerator({
      name: brandName,
      baseUrl: protocol === "anthropic" ? anthropicBaseUrl : baseUrl,
      apiKey: (explicitKey && explicitKey.trim() ? explicitKey : undefined) ?? ephemeralKey ?? undefined,
      model: target?.id || "deepseek-v4.1-flash",
      rawModel: target?.id || "deepseek-v4.1-flash",
      protocol,
      client: effectiveClient,
    });
  };

  const handleConfigureKey = (apiKey: string) => {
    openModelConfig(defaultModel, apiKey || undefined);
  };

  const openEnterpriseInquiry = () => {
    appStore.openInquiryModal("enterprise", "官方自营 API · 团队采购与对公开票");
  };

  const resetFilters = () => {
    setFamily("all");
    setTool("all");
    setQuery("");
  };

  const handleSelectView = (next: SelfApiView) => {
    if (next === "overview") {
      selectRoom("docs");
      return;
    }
    selectRoom(next);
  };

  const unitLabel = unit === "1M" ? "元 / 1M" : "元 / 1K";
  const showSearchBox = allModels.length > 10;
  const freeCampaign = catalog?.freeCampaign ?? null;
  const multiChannelActive = catalog?.multiChannelActive === true;
  const freeCampaignLabel = freeCampaign
    ? `每日免费 ${freeCampaign.dailyCalls} 次 ${freeCampaign.modelDisplayName} · 免充直连`
    : null;

  const modelsToolbarRight = (
    <div className="flex flex-wrap items-center gap-2">
      <V3SegmentedControl<PriceUnit>
        ariaLabel="计价单位"
        value={unit}
        onChange={setUnit}
        options={[
          { value: "1M", label: "1M" },
          { value: "1K", label: "1K" },
        ]}
      />
      {showSearchBox && (
        <div className="relative min-w-[150px] sm:w-[190px]">
          <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜模型名或 ID…"
            aria-label="搜索模型"
            className="h-7 w-full rounded-md border border-slate-200 bg-white pr-2 pl-7 text-[16px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none sm:text-[11.5px] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>
      )}
      {hasFilters && (
        <button
          type="button"
          onClick={resetFilters}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11.5px] text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
        >
          <RotateCcw className="h-3 w-3" />
          <span>重置</span>
        </button>
      )}
    </div>
  );

  const modelsContent = (
    <section aria-label="主力模型与价格">
      {/* Structured Family + Coding Tool Filters (grounded slate toolbar surface) */}
      {allModels.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/90 bg-slate-50/95 px-4 py-2.5 sm:px-5 dark:border-slate-800 dark:bg-slate-950/45">
          <div className="flex flex-wrap items-center gap-2">
            <V3SegmentedControl<FamilyFilter>
              ariaLabel="模型系列筛选"
              value={family}
              onChange={setFamily}
              options={familyOptions}
            />
            <V3SegmentedControl<ToolShortcut>
              ariaLabel="按客户端快捷筛选"
              value={tool}
              onChange={setTool}
              options={[
                { value: "all", label: "全部场景" },
                { value: "claude_code", label: "Claude Code" },
                { value: "codex", label: "Codex CLI" },
                { value: "cursor", label: "Cursor" },
              ]}
            />
          </div>
          <Link
            href="/"
            className="hidden sm:inline-flex items-center gap-1 text-[12px] font-medium text-slate-600 transition-colors hover:text-blue-700 dark:text-slate-400 dark:hover:text-blue-400"
          >
            <span>对比全网 9,073 站行情</span>
            <ArrowRight className="h-3 w-3" />
          </Link>
        </div>
      )}

      {catalogQ.isPending && !catalog ? (
        <div role="status" className="py-12 text-center text-[12.5px] text-slate-500 dark:text-slate-400">
          正在加载主力模型目录…
        </div>
      ) : catalogQ.isError && !catalog ? (
        <V3EmptyState
          tone="amber"
          title="暂时无法加载模型目录"
          description={
            catalogQ.error instanceof GatewayApiError
              ? catalogQ.error.message
              : "服务暂时繁忙，请稍后重试。"
          }
          action={
            <button
              type="button"
              onClick={() => void catalogQ.refetch()}
              className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-[12px] font-semibold text-white hover:bg-blue-700"
            >
              重新加载
            </button>
          }
        />
      ) : filteredModels.length === 0 ? (
        <V3EmptyState
          title="暂无匹配模型"
          description={hasFilters ? "可放宽筛选条件查看全部在售主力模型。" : "当前暂无可用模型。"}
          action={
            hasFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="text-[12px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
              >
                显示全部模型
              </button>
            )
          }
        />
      ) : (
        <>
          {/* Desktop Flat Table: High-Contrast Header, Crisp Dividers & Strict Semantic Colors */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-left text-[12.5px] tnum">
              <thead>
                <tr className="border-b border-slate-200/95 bg-slate-100/85 text-[11.5px] font-semibold text-slate-700 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-300">
                  <th className="whitespace-nowrap px-4 py-2.5 sm:px-5">模型与适用协议</th>
                  <th className="whitespace-nowrap px-3 py-2.5">人民币按量单价（{unitLabel}）</th>
                  <th className="whitespace-nowrap px-3 py-2.5">上下文</th>
                  <th className="whitespace-nowrap px-4 py-2.5 text-right sm:px-5">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/85 dark:divide-slate-800">
                {filteredModels.map((m) => {
                  const isExpanded = expandedModelId === m.id;
                  const discount = computeOfficialDiscount(
                    m.inputCnyPerM,
                    m.officialInputCnyPerM,
                    signedIn,
                    walletBalanceCny,
                  );
                  const isFreeModel = Boolean(freeCampaign && freeCampaign.modelId === m.id);
                  const modelCopyKey = `model:${m.id}`;
                  const protoSummary = m.protocols.map(normalizeProtocolLabel).join(" / ");

                  return (
                    <Fragment key={m.id}>
                      <tr
                        className={`transition-colors ${
                          isFreeModel
                            ? "border-l-[3px] border-l-emerald-500 bg-emerald-50/55 hover:bg-emerald-50/80 dark:bg-emerald-950/20 dark:hover:bg-emerald-950/30"
                            : "hover:bg-slate-50/95 dark:hover:bg-slate-800/35"
                        }`}
                      >
                        <td className="px-4 py-3.5 align-top sm:px-5">
                          <div className="flex items-start gap-2.5">
                            <ModelFamilyLogo family={m.family} size={18} className="mt-0.5 shrink-0" />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[14px] font-bold tracking-tight text-slate-950 dark:text-white">
                                  {m.displayName}
                                </span>
                                {isFreeModel && freeCampaign && (
                                  <span className="rounded-md bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white dark:bg-emerald-500 dark:text-slate-950">
                                    每日免费 {freeCampaign.dailyCalls} 次
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void handleCopy(modelCopyKey, m.id)}
                                  title="点击复制模型 ID"
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200/95 bg-slate-100/90 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-blue-950/60 dark:hover:text-blue-300"
                                >
                                  <span>{m.id}</span>
                                  {copiedId === modelCopyKey ? (
                                    <Check className="h-3 w-3 text-emerald-600" />
                                  ) : (
                                    <Copy className="h-2.5 w-2.5 text-slate-400" />
                                  )}
                                </button>
                                {copyFailedId === modelCopyKey && (
                                  <span className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                                    复制失败
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 max-w-[460px] truncate text-[12px] text-slate-600 dark:text-slate-400">
                                {m.description}
                                {protoSummary && (
                                  <span className="text-slate-400 dark:text-slate-500">
                                    {m.description ? " · " : ""}支持 {protoSummary}
                                  </span>
                                )}
                              </p>
                            </div>
                          </div>
                        </td>

                        <td className="px-3 py-3.5 align-top">
                          {isFreeModel && freeCampaign && (
                            <div className="mb-1 text-[12px] font-bold text-emerald-700 dark:text-emerald-400">
                              今日前 {freeCampaign.dailyCalls} 次 ¥0 免费
                              <span className="ml-1.5 font-normal text-[11px] text-slate-500 dark:text-slate-400">
                                超出按下方单价
                              </span>
                            </div>
                          )}
                          <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1 whitespace-nowrap font-mono">
                            <span className="text-[13.5px] font-bold text-slate-950 dark:text-white">
                              <span className="font-sans text-[11px] font-medium text-slate-500 dark:text-slate-400">入 </span>
                              {formatModelPrice(m.inputCnyPerM, unit)}
                            </span>
                            <span className="text-[13.5px] font-bold text-slate-900 dark:text-slate-100">
                              <span className="font-sans text-[11px] font-medium text-slate-500 dark:text-slate-400">出 </span>
                              {formatModelPrice(m.outputCnyPerM, unit)}
                            </span>
                            {m.cacheReadCnyPerM != null && (
                              <span className="text-[12px] font-medium text-slate-600 dark:text-slate-400">
                                <span className="font-sans text-[11px] text-slate-400 dark:text-slate-500">缓 </span>
                                {formatModelPrice(m.cacheReadCnyPerM, unit)}
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            {discount && (
                              <span className="inline-block whitespace-nowrap rounded border border-blue-200/90 bg-blue-50/90 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/60 dark:text-blue-300">
                                约官网 {discount.foldLabel} 折
                              </span>
                            )}
                            {discount?.powerHint && (
                              <span className="text-[11px] text-slate-600 dark:text-slate-400">
                                {discount.powerHint}
                              </span>
                            )}
                            <Link
                              href={`/?q=${encodeURIComponent(m.id)}`}
                              className="text-[11px] font-medium text-slate-500 transition-colors hover:text-blue-700 hover:underline dark:text-slate-400 dark:hover:text-blue-400"
                            >
                              全网比价 →
                            </Link>
                          </div>
                        </td>

                        <td className="px-3 py-3.5 align-top whitespace-nowrap font-mono text-[12.5px] font-semibold text-slate-700 dark:text-slate-300">
                          {formatContextWindow(m.contextWindow)}
                        </td>

                        <td className="px-4 py-3.5 align-top text-right whitespace-nowrap sm:px-5">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openModelConfig(m)}
                              className="inline-flex h-7.5 items-center gap-1 rounded-md border border-slate-300/90 bg-white px-2.5 text-[12px] font-semibold text-slate-800 shadow-2xs transition-colors hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            >
                              <Terminal className="h-3 w-3 text-slate-500 dark:text-slate-400" />
                              <span>配端</span>
                            </button>
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() => setExpandedModelId(isExpanded ? null : m.id)}
                              className={`inline-flex h-7.5 items-center gap-1 rounded-md border px-2.5 text-[12px] font-semibold shadow-2xs transition-colors ${
                                isExpanded
                                  ? "border-blue-500 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-600 dark:text-white"
                                  : "border-slate-300/90 bg-white text-slate-800 hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                              }`}
                            >
                              <Code2 className="h-3 w-3" />
                              <span>代码</span>
                            </button>
                          </div>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr>
                          <td colSpan={4} className="p-0">
                            <InlineCodeSnippet
                              model={m}
                              baseUrl={baseUrl}
                              anthropicBaseUrl={anthropicBaseUrl}
                              apiKey={ephemeralKey}
                              initialLang={tool === "claude_code" ? "claude_code" : "curl"}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Flat Rows */}
          <div className="divide-y divide-slate-200/85 md:hidden dark:divide-slate-800">
            {filteredModels.map((m) => {
              const isExpanded = expandedModelId === m.id;
              const discount = computeOfficialDiscount(
                m.inputCnyPerM,
                m.officialInputCnyPerM,
                signedIn,
                walletBalanceCny,
              );
              const isFreeModel = Boolean(freeCampaign && freeCampaign.modelId === m.id);
              const modelCopyKey = `m-mobile:${m.id}`;
              const protoSummary = m.protocols.map(normalizeProtocolLabel).join(" / ");

              return (
                <div
                  key={m.id}
                  className={
                    isFreeModel
                      ? "border-l-[3px] border-l-emerald-500 bg-emerald-50/55 dark:bg-emerald-950/20"
                      : undefined
                  }
                >
                  <div className="px-3.5 py-3.5 tnum">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <ModelFamilyLogo family={m.family} size={17} />
                        <span className="truncate text-[14px] font-bold text-slate-950 dark:text-white">
                          {m.displayName}
                        </span>
                        {isFreeModel && freeCampaign && (
                          <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10.5px] font-semibold text-white dark:bg-emerald-500 dark:text-slate-950">
                            每日免费 {freeCampaign.dailyCalls} 次
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 font-mono text-[12px] font-semibold text-slate-600 dark:text-slate-400">
                        {formatContextWindow(m.contextWindow)}
                      </span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleCopy(modelCopyKey, m.id)}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      >
                        <span>{m.id}</span>
                        {copiedId === modelCopyKey ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Copy className="h-2.5 w-2.5 opacity-60" />
                        )}
                      </button>
                      {discount && (
                        <span className="rounded border border-blue-200/90 bg-blue-50/90 px-1.5 py-0.5 text-[10.5px] font-semibold text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/60 dark:text-blue-300">
                          约官网 {discount.foldLabel} 折
                        </span>
                      )}
                    </div>

                    <p className="mt-1 text-[11.5px] text-slate-600 dark:text-slate-400">
                      {m.description}
                      {protoSummary && (
                        <span className="text-slate-400 dark:text-slate-500">
                          {m.description ? " · " : ""}支持 {protoSummary}
                        </span>
                      )}
                    </p>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 font-mono">
                        <span className="text-[13px] font-bold text-slate-950 dark:text-white">
                          <span className="font-sans text-[11px] font-medium text-slate-500">入 </span>
                          {formatModelPrice(m.inputCnyPerM, unit)}
                        </span>
                        <span className="text-[13px] font-bold text-slate-900 dark:text-slate-200">
                          <span className="font-sans text-[11px] font-medium text-slate-500">出 </span>
                          {formatModelPrice(m.outputCnyPerM, unit)}
                        </span>
                        {m.cacheReadCnyPerM != null && (
                          <span className="text-[11.5px] font-medium text-slate-600 dark:text-slate-400">
                            <span className="font-sans text-[10.5px] text-slate-400">缓 </span>
                            {formatModelPrice(m.cacheReadCnyPerM, unit)}
                          </span>
                        )}
                        <span className="font-sans text-[10.5px] text-slate-500">/{unit}</span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openModelConfig(m)}
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-[11.5px] font-semibold text-slate-800 shadow-2xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                        >
                          配端
                        </button>
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() => setExpandedModelId(isExpanded ? null : m.id)}
                          className={`inline-flex min-h-[30px] items-center gap-1 rounded-md border px-2.5 text-[11.5px] font-semibold shadow-2xs ${
                            isExpanded
                              ? "border-blue-500 bg-blue-600 text-white"
                              : "border-slate-300 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          }`}
                        >
                          代码
                        </button>
                      </div>
                    </div>
                  </div>

                  {isExpanded && (
                    <InlineCodeSnippet
                      model={m}
                      baseUrl={baseUrl}
                      anthropicBaseUrl={anthropicBaseUrl}
                      apiKey={ephemeralKey}
                      initialLang={tool === "claude_code" ? "claude_code" : "curl"}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );

  const hasAnyKey = signedIn && (consoleMeta.keyCount > 0 || Boolean(ephemeralKey));

  const docsContent = (
    <div className="divide-y divide-slate-200/90 dark:divide-slate-800">
      {/* Step 1: Prepare Key */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span
              className={`inline-flex h-5.5 w-5.5 items-center justify-center rounded-full font-mono text-[11.5px] font-bold ${
                hasAnyKey
                  ? "bg-emerald-600 text-white"
                  : "bg-blue-600 text-white"
              }`}
            >
              {hasAnyKey ? "✓" : "1"}
            </span>
            <h3 className="text-[14px] font-bold text-slate-950 dark:text-white">
              准备一把 API 密钥
            </h3>
          </div>
          <p className="mt-1 pl-8 text-[12.5px] text-slate-600 dark:text-slate-400">
            {!signedIn
              ? "共用当前比价网账号，登录后一键生成密钥即可免费试跑 DeepSeek。"
              : hasAnyKey
                ? `你已拥有 ${Math.max(consoleMeta.keyCount, 1)} 把有效密钥，同一把 Key 可调用全部主力模型。`
                : "还没有密钥，点右侧按钮立即生成（无需先充值，免费额度自动生效）。"}
          </p>
        </div>

        <div className="pl-8 sm:pl-0">
          {!signedIn ? (
            <button
              type="button"
              onClick={() => appStore.setAuthModalOpen(true)}
              className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-[12.5px] font-semibold text-white shadow-xs hover:bg-blue-700"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>登录领免费 Key</span>
            </button>
          ) : !hasAnyKey ? (
            <button
              type="button"
              disabled={consoleMeta.creatingKey || consoleMeta.walletFrozen}
              onClick={() => consoleRef.current?.quickCreateFirstKey()}
              className="inline-flex h-8.5 items-center gap-1 rounded-lg bg-blue-600 px-4 text-[12.5px] font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{consoleMeta.creatingKey ? "生成中…" : "一键生成第一把 Key"}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => selectRoom("keys")}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-[12px] font-semibold text-slate-800 shadow-2xs hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <span>管理密钥</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Step 2: Copy Endpoint or 1-Click Client Setup */}
      <div className="bg-slate-50/55 px-4 py-4 sm:px-5 dark:bg-slate-950/25">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-5.5 w-5.5 items-center justify-center rounded-full bg-slate-800 font-mono text-[11.5px] font-bold text-white dark:bg-slate-700">
            2
          </span>
          <h3 className="text-[14px] font-bold text-slate-950 dark:text-white">
            复制接口地址，或一键配置常用工具
          </h3>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/95 bg-slate-100/80 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                OpenAI 兼容（Chat / Responses / Cursor / Codex）
              </div>
              <div className="truncate font-mono text-[12.5px] font-semibold text-slate-950 dark:text-slate-100">
                {baseUrl}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCopy("docs-openai", baseUrl)}
              className="inline-flex h-7.5 shrink-0 items-center gap-1 rounded-md border border-slate-300/90 bg-white px-2.5 text-[11.5px] font-semibold text-slate-800 shadow-2xs hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              {copiedId === "docs-openai" ? (
                <Check className="h-3 w-3 text-emerald-600" />
              ) : (
                <Copy className="h-3 w-3 text-slate-500" />
              )}
              <span>
                {copiedId === "docs-openai"
                  ? "已复制"
                  : copyFailedId === "docs-openai"
                    ? "失败"
                    : "复制"}
              </span>
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/95 bg-slate-100/80 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Anthropic 兼容（Claude Code / Messages SDK）
              </div>
              <div className="truncate font-mono text-[12.5px] font-semibold text-slate-950 dark:text-slate-100">
                {anthropicBaseUrl}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCopy("docs-anthropic", anthropicBaseUrl)}
              className="inline-flex h-7.5 shrink-0 items-center gap-1 rounded-md border border-slate-300/90 bg-white px-2.5 text-[11.5px] font-semibold text-slate-800 shadow-2xs hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              {copiedId === "docs-anthropic" ? (
                <Check className="h-3 w-3 text-emerald-600" />
              ) : (
                <Copy className="h-3 w-3 text-slate-500" />
              )}
              <span>
                {copiedId === "docs-anthropic"
                  ? "已复制"
                  : copyFailedId === "docs-anthropic"
                    ? "失败"
                    : "复制"}
              </span>
            </button>
          </div>
        </div>

        <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {(
            [
              {
                id: "claude_code" as const,
                title: "配进 Claude Code",
                desc: "原生 Messages 协议直连 Sonnet / Opus",
                model: allModels.find((m) => m.family === "Claude") ?? defaultModel,
              },
              {
                id: "codex" as const,
                title: "配进 Codex CLI",
                desc: "Responses 协议直连 GPT-6.2 / DeepSeek",
                model: allModels.find((m) => m.family === "GPT") ?? defaultModel,
              },
              {
                id: "cursor" as const,
                title: "配进 Cursor / 客户端",
                desc: "标准 OpenAI 接口，改一行地址即用",
                model: allModels.find((m) => m.family === "DeepSeek") ?? defaultModel,
              },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => openModelConfig(item.model, undefined, item.id)}
              className="flex items-center justify-between gap-2 rounded-lg border border-slate-300/90 bg-white px-3.5 py-2.5 text-left shadow-2xs transition-all hover:border-blue-400 hover:bg-blue-50/40 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-blue-700 dark:hover:bg-blue-950/25"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[13px] font-bold text-slate-950 dark:text-white">
                  <Terminal className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                  <span>{item.title}</span>
                </div>
                <p className="mt-0.5 truncate text-[11.5px] text-slate-600 dark:text-slate-400">
                  {item.desc}
                </p>
              </div>
              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            </button>
          ))}
        </div>
      </div>

      {/* Step 3: Live Code Generator */}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-5.5 w-5.5 items-center justify-center rounded-full bg-slate-800 font-mono text-[11.5px] font-bold text-white dark:bg-slate-700">
              3
            </span>
            <h3 className="text-[14px] font-bold text-slate-950 dark:text-white">
              直接复制调用代码验证
            </h3>
          </div>
          {allModels.length > 1 && (
            <select
              aria-label="选择示例模型"
              value={docsModel.id}
              onChange={(e) => setDocsModelId(e.target.value)}
              className="h-8 rounded-md border border-slate-300/90 bg-white px-2.5 font-mono text-[12px] font-medium text-slate-900 shadow-2xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              {allModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName} ({m.id})
                </option>
              ))}
            </select>
          )}
        </div>
        <InlineCodeSnippet
          model={docsModel}
          baseUrl={baseUrl}
          anthropicBaseUrl={anthropicBaseUrl}
          apiKey={ephemeralKey}
          initialLang={hasProtocol(docsModel, "messages") ? "claude_code" : "curl"}
        />
      </div>
    </div>
  );

  const footerContent = (
    <footer className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-200/90 bg-slate-50/85 px-4 py-2.5 text-[12px] sm:px-5 dark:border-slate-800 dark:bg-slate-950/35">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-slate-400">
        <span className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-slate-200">
          <Building2 className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
          团队采购与对公开票
        </span>
        <span>支持企业对公打款与增值税发票</span>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={openEnterpriseInquiry}
          className="inline-flex min-h-[28px] sm:min-h-0 items-center gap-1 rounded-md border border-slate-300/90 bg-white px-2.5 py-1 text-[11.5px] font-semibold text-slate-800 shadow-2xs transition-colors hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          <FileCheck2 className="h-3 w-3" />
          <span>对公 / 开票</span>
        </button>
        <Link
          href="/business"
          className="text-[11.5px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
        >
          对公流程 →
        </Link>
        <Link href="/governance" className="text-[11.5px] text-slate-500 hover:text-blue-600">
          透明度说明
        </Link>
      </div>
    </footer>
  );

  return (
    <>
      <SelfApiShell
        activeRoom={activeRoom}
        onSelectRoom={selectRoom}
        baseUrl={baseUrl}
        copiedEndpoint={copiedId === "top-endpoint"}
        copyFailedEndpoint={copyFailedId === "top-endpoint"}
        onCopyEndpoint={() => void handleCopy("top-endpoint", baseUrl)}
        modelCount={allModels.length}
        freeCampaignLabel={freeCampaignLabel}
        multiChannelActive={multiChannelActive}
        meta={consoleMeta}
        onQuickCreateKey={() => consoleRef.current?.quickCreateFirstKey()}
        onOpenRecharge={() => consoleRef.current?.openRecharge()}
        onOpenClientConfig={() => openModelConfig()}
        onOpenEnterpriseInquiry={openEnterpriseInquiry}
      >
        <GatewayConsolePanel
          ref={consoleRef}
          catalog={catalog}
          baseUrl={baseUrl}
          anthropicBaseUrl={anthropicBaseUrl}
          brandName={brandName}
          activeView={activeRoom}
          onSelectView={handleSelectView}
          standaloneConsole
          modelCount={allModels.length}
          modelsToolbarRight={modelsToolbarRight}
          modelsContent={modelsContent}
          docsContent={docsContent}
          footerContent={footerContent}
          onCreatedKeyChange={setEphemeralKey}
          onWalletBalanceChange={setWalletBalanceCny}
          onMetaChange={setConsoleMeta}
          onConfigureKey={handleConfigureKey}
          onOpenEnterpriseInquiry={openEnterpriseInquiry}
        />
      </SelfApiShell>

      <ApiStatusPopover
        catalogEndpoints={catalog?.apiEndpoints}
        fallbackBaseUrl={baseUrl}
        fallbackRootUrl={anthropicBaseUrl}
      />
    </>
  );
}
