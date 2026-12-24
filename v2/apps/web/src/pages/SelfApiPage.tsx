import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "wouter";
import {
  Building2,
  Check,
  Code2,
  Copy,
  FileCheck2,
  FlaskConical,
  KeyRound,
  RotateCcw,
  Search,
  Store,
  Terminal,
  Wallet,
  Zap,
} from "lucide-react";
import { ApiStatusPopover } from "../components/ApiStatusPopover";
import { FreeTrialStrip } from "../components/FreeTrialStrip";
import {
  GatewayConsolePanel,
  type GatewayConsoleHandle,
} from "../components/GatewayConsolePanel";
import { ModelFamilyLogo } from "../components/ModelFamilyLogo";
import {
  V3EmptyState,
  V3PageHeader,
  V3SegmentedControl,
  V3WorkspaceFrame,
} from "../components/V3Primitives";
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
    <div className="bg-slate-50/75 px-3.5 py-3 sm:px-4 dark:bg-slate-950/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <V3SegmentedControl<SnippetLang>
            ariaLabel="示例代码语言"
            value={lang}
            onChange={setLang}
            options={tabs}
          />
          {apiKey && (
            <span className="text-[11px] text-amber-700 dark:text-amber-300">
              已填入刚创建的密钥，请勿对外分享
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void handleCopyCode()}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          {copyState === "ok" ? (
            <Check className="h-3 w-3 text-emerald-600" />
          ) : (
            <Copy className="h-3 w-3" />
          )}
          <span>
            {copyState === "ok" ? "已复制代码" : copyState === "fail" ? "复制失败，请手动复制" : "复制代码"}
          </span>
        </button>
      </div>
      <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-950 px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-slate-100">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function SelfApiPage() {
  usePageSeo({
    title: "中转雷达 API · 自营统一接口与按量计费 | 中转雷达",
    description:
      "中转雷达 API 自营统一接口，提供 DeepSeek、Claude、GPT 主力模型按量计费，人民币结算、多上游自动容灾、报错零扣费。",
    canonicalPath: "/api",
  });

  const { authToken } = useAppStore();
  const signedIn = Boolean(authToken);
  const consoleRef = useRef<GatewayConsoleHandle>(null);

  const [ephemeralKey, setEphemeralKey] = useState<string | null>(null);
  const [walletBalanceCny, setWalletBalanceCny] = useState<number | null>(null);
  const routeSearch = useSearch();
  const [family, setFamily] = useState<FamilyFilter>("all");
  const [tool, setTool] = useState<ToolShortcut>("all");
  const [unit, setUnit] = useState<PriceUnit>("1M");
  const [query, setQuery] = useState("");
  const [expandedModelId, setExpandedModelId] = useState<string | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyFailedId, setCopyFailedId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const handledPayOrderRef = useRef<string | null>(null);

  useEffect(() => {
    if (!authToken) {
      setEphemeralKey(null);
      setWalletBalanceCny(null);
    }
  }, [authToken]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(routeSearch || window.location.search);
    const payOrder = (params.get("pay_order") || "").trim();
    const action = (params.get("action") || "").trim().toLowerCase();
    const tab = (params.get("tab") || "").trim().toLowerCase();

    if (payOrder) {
      if (!authToken || handledPayOrderRef.current === payOrder) return;
      handledPayOrderRef.current = payOrder;
      params.delete("pay_order");
      const nextSearch = params.toString();
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`,
      );
      consoleRef.current?.openRecharge("online", payOrder);
      return;
    }

    if (action === "recharge") {
      params.delete("action");
      const nextSearch = params.toString();
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`,
      );
      if (!authToken) {
        appStore.openAuthGate("登录后即可在线充值或兑换自营 API 额度", "login");
      } else {
        consoleRef.current?.openRecharge();
      }
      return;
    }

    if (tab === "keys" || tab === "usage" || tab === "recharge") {
      params.delete("tab");
      const nextSearch = params.toString();
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`,
      );
      if (!authToken) {
        appStore.openAuthGate("登录后即可管理自营 API 密钥与账单明细", "login");
      } else {
        consoleRef.current?.focusPanel(tab);
      }
    }
  }, [authToken, routeSearch]);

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
  const brandName = catalog?.brandName || "中转雷达 API";
  const baseUrl = (catalog?.baseUrl || `${fallbackOrigin}/v1`).replace(/\/+$/, "");
  const anthropicBaseUrl = (catalog?.anthropicBaseUrl || fallbackOrigin).replace(/\/+$/, "");

  const allModels = useMemo(() => {
    const raw = catalog?.models ?? [];
    // Deduplicate strictly by model ID and sort by sortOrder ascending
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
      opts.push({ value: fam, label: fam, count: cnt > 0 ? cnt : undefined });
    }
    // Include Gemini / Other dynamically only if catalog actually serves them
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

  const openModelConfig = (model?: GatewayCatalogModel, explicitKey?: string) => {
    const target = model ?? defaultModel;
    const protocol: "openai" | "anthropic" =
      tool === "codex" || tool === "cursor"
        ? "openai"
        : target && hasProtocol(target, "messages")
          ? "anthropic"
          : "openai";
    const client: PreferredClientId | undefined =
      tool === "claude_code"
        ? "claude_code"
        : tool === "codex"
          ? "codex"
          : tool === "cursor"
            ? "cursor"
            : undefined;
    appStore.openConfigGenerator({
      name: brandName,
      baseUrl: protocol === "anthropic" ? anthropicBaseUrl : baseUrl,
      apiKey: explicitKey ?? ephemeralKey ?? undefined,
      model: target?.id || "deepseek-v4.1-flash",
      rawModel: target?.id || "deepseek-v4.1-flash",
      protocol,
      client,
    });
  };

  const openFreeTrialConfig = (modelId: string) => {
    const matched = allModels.find((m) => m.id === modelId);
    const messagesOnly = Boolean(
      matched && hasProtocol(matched, "messages") && !hasProtocol(matched, "chat"),
    );
    appStore.openConfigGenerator({
      name: brandName,
      baseUrl: messagesOnly ? anthropicBaseUrl : baseUrl,
      apiKey: ephemeralKey ?? undefined,
      model: modelId,
      rawModel: modelId,
      protocol: messagesOnly ? "anthropic" : "openai",
    });
  };

  const handleConfigureKey = (apiKey: string) => {
    openModelConfig(defaultModel, apiKey);
  };

  const handlePrimaryKeyAction = () => {
    if (!authToken) {
      appStore.setAuthModalOpen(true);
      return;
    }
    consoleRef.current?.focusPanel("keys");
  };

  const handlePrimaryRechargeAction = () => {
    consoleRef.current?.openRecharge();
  };

  const openEnterpriseInquiry = () => {
    appStore.openInquiryModal("enterprise", "中转雷达 API · 团队充值与对公开票");
  };

  const openUpstreamPartnerInquiry = () => {
    appStore.openInquiryModal("business", "中转雷达 API · 多渠道上游后台对接");
  };

  const resetFilters = () => {
    setFamily("all");
    setTool("all");
    setQuery("");
  };

  const unitLabel = unit === "1M" ? "元 / 1M" : "元 / 1K";

  return (
    <div className="mx-auto max-w-[1200px] pb-12">
      <V3WorkspaceFrame>
        {/* Page Header */}
        <V3PageHeader
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>{brandName}</span>
              <span className="rounded-md bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                自营统一接口
              </span>
            </span>
          }
          meta={
            <>
              <button
                type="button"
                onClick={() => void handleCopy("endpoint", baseUrl)}
                title="点击复制接口地址"
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11.5px] text-slate-800 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:text-blue-300"
              >
                <span>{baseUrl}</span>
                {copiedId === "endpoint" ? (
                  <Check className="h-3 w-3 text-emerald-600" />
                ) : (
                  <Copy className="h-3 w-3 text-slate-400" />
                )}
                {copiedId === "endpoint" && (
                  <span className="font-sans text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                    已复制
                  </span>
                )}
                {copyFailedId === "endpoint" && (
                  <span className="font-sans text-[11px] font-medium text-rose-600 dark:text-rose-400">
                    复制失败
                  </span>
                )}
              </button>
              <span>统一余额 · 按量计费 · 人民币结算</span>
              <span>多上游自动容灾</span>
              <span>报错零扣费</span>
              {allModels.length > 0 && <span>{allModels.length} 款主力模型</span>}
            </>
          }
          actions={
            <>
              <button
                type="button"
                onClick={() => openModelConfig()}
                className="inline-flex min-h-[34px] sm:min-h-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 sm:py-1 text-[12px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Zap className="h-3.5 w-3.5 shrink-0" />
                <span>一键配客户端</span>
              </button>
              {!authToken && (
                <>
                  <button
                    type="button"
                    onClick={handlePrimaryRechargeAction}
                    className="inline-flex min-h-[34px] sm:min-h-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 sm:py-1 text-[12px] font-medium text-emerald-700 transition-colors hover:border-emerald-300 hover:bg-emerald-50 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-950/80"
                  >
                    <Wallet className="h-3.5 w-3.5 shrink-0" />
                    <span>去充值</span>
                  </button>
                  <button
                    type="button"
                    onClick={handlePrimaryKeyAction}
                    className="inline-flex min-h-[34px] sm:min-h-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-blue-600 px-3 py-1.5 sm:py-1 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700"
                  >
                    <KeyRound className="h-3.5 w-3.5 shrink-0" />
                    <span>创建 API Key</span>
                  </button>
                </>
              )}
            </>
          }
        />

        {/* Zero-Recharge Free Trial Strip */}
        <FreeTrialStrip
          freeCampaign={catalog?.freeCampaign}
          onFocusKeys={() => consoleRef.current?.focusPanel("keys")}
          onQuickConfig={openFreeTrialConfig}
        />

        {/* Workspace Band 1: Unified Account Console */}
        <GatewayConsolePanel
          ref={consoleRef}
          catalog={catalog}
          baseUrl={baseUrl}
          brandName={brandName}
          onCreatedKeyChange={setEphemeralKey}
          onWalletBalanceChange={setWalletBalanceCny}
          onConfigureKey={handleConfigureKey}
          onOpenEnterpriseInquiry={openEnterpriseInquiry}
        />

        {/* Workspace Band 2: Curated DS / Claude / GPT Catalog & Quick-Start */}
        <section aria-label="主力模型与价格">
          {/* Single Compact Toolbar Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/45 px-3.5 py-2 sm:px-4 dark:border-slate-800 dark:bg-slate-950/35">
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
                  { value: "all", label: "全部工具" },
                  { value: "claude_code", label: "Claude Code" },
                  { value: "codex", label: "Codex CLI" },
                  { value: "cursor", label: "Cursor" },
                ]}
              />
            </div>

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
          </div>

          {/* Model Table / States */}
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
              {/* Desktop Flat Table */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full border-collapse text-left text-[12.5px] tnum">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50/35 text-[11px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/25 dark:text-slate-400">
                      <th className="whitespace-nowrap px-4 py-2">模型</th>
                      <th className="whitespace-nowrap px-3 py-2">按量单价（{unitLabel}）</th>
                      <th className="whitespace-nowrap px-3 py-2">上下文</th>
                      <th className="whitespace-nowrap px-4 py-2 text-right">快捷操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredModels.map((m) => {
                      const isExpanded = expandedModelId === m.id;
                      const discount = computeOfficialDiscount(
                        m.inputCnyPerM,
                        m.officialInputCnyPerM,
                        signedIn,
                        walletBalanceCny,
                      );
                      const playgroundHref = `/playground?model=${encodeURIComponent(m.id)}&baseUrl=${encodeURIComponent(baseUrl)}&name=${encodeURIComponent(brandName)}`;
                      const modelCopyKey = `model:${m.id}`;

                      return (
                        <Fragment key={m.id}>
                          <tr className="transition-colors hover:bg-slate-50/55 dark:hover:bg-slate-800/30">
                            <td className="px-4 py-3 align-top">
                              <div className="flex items-start gap-2.5">
                                <ModelFamilyLogo family={m.family} size={16} className="mt-0.5" />
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                                      {m.displayName}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => void handleCopy(modelCopyKey, m.id)}
                                      title="点击复制模型 ID"
                                      className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 transition-colors hover:bg-blue-50 hover:text-blue-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-blue-950/60 dark:hover:text-blue-300"
                                    >
                                      <span>{m.id}</span>
                                      {copiedId === modelCopyKey ? (
                                        <Check className="h-3 w-3 text-emerald-600" />
                                      ) : (
                                        <Copy className="h-2.5 w-2.5 opacity-60" />
                                      )}
                                    </button>
                                    {copyFailedId === modelCopyKey && (
                                      <span className="text-[11px] text-rose-600 dark:text-rose-400">
                                        复制失败
                                      </span>
                                    )}
                                    {m.protocols.map((proto) => (
                                      <span
                                        key={proto}
                                        className="rounded border border-slate-200 px-1.5 py-[1px] text-[10.5px] font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300"
                                      >
                                        {normalizeProtocolLabel(proto)}
                                      </span>
                                    ))}
                                  </div>
                                  {m.description && (
                                    <p className="mt-1 max-w-[460px] truncate text-[11.5px] text-slate-500 dark:text-slate-400">
                                      {m.description}
                                    </p>
                                  )}
                                </div>
                              </div>
                            </td>

                            <td className="px-3 py-3 align-top">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 whitespace-nowrap font-mono text-[12px]">
                                <span className="text-slate-900 dark:text-slate-100">
                                  <span className="font-sans text-[11px] text-slate-400">入 </span>
                                  {formatModelPrice(m.inputCnyPerM, unit)}
                                </span>
                                <span className="text-slate-700 dark:text-slate-300">
                                  <span className="font-sans text-[11px] text-slate-400">出 </span>
                                  {formatModelPrice(m.outputCnyPerM, unit)}
                                </span>
                                {m.cacheReadCnyPerM != null && (
                                  <span className="text-emerald-700 dark:text-emerald-400">
                                    <span className="font-sans text-[11px] opacity-80">缓 </span>
                                    {formatModelPrice(m.cacheReadCnyPerM, unit)}
                                  </span>
                                )}
                              </div>
                              {discount && (
                                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <span className="inline-block whitespace-nowrap rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                    约官网 {discount.foldLabel} 折
                                  </span>
                                  {discount.powerHint && (
                                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                      {discount.powerHint}
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>

                            <td className="px-3 py-3 align-top whitespace-nowrap font-mono text-[12px] text-slate-600 dark:text-slate-300">
                              {formatContextWindow(m.contextWindow)}
                            </td>

                            <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openModelConfig(m)}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                >
                                  <Terminal className="h-3 w-3" />
                                  <span>配端</span>
                                </button>
                                <button
                                  type="button"
                                  aria-expanded={isExpanded}
                                  onClick={() => setExpandedModelId(isExpanded ? null : m.id)}
                                  className={`inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[11.5px] font-medium transition-colors ${
                                    isExpanded
                                      ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                                      : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                                  }`}
                                >
                                  <Code2 className="h-3 w-3" />
                                  <span>代码</span>
                                </button>
                                <Link
                                  href={playgroundHref}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:text-emerald-300"
                                >
                                  <FlaskConical className="h-3 w-3" />
                                  <span>试跑</span>
                                </Link>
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
              <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
                {filteredModels.map((m) => {
                  const isExpanded = expandedModelId === m.id;
                  const discount = computeOfficialDiscount(
                    m.inputCnyPerM,
                    m.officialInputCnyPerM,
                    signedIn,
                    walletBalanceCny,
                  );
                  const playgroundHref = `/playground?model=${encodeURIComponent(m.id)}&baseUrl=${encodeURIComponent(baseUrl)}&name=${encodeURIComponent(brandName)}`;
                  const modelCopyKey = `m-mobile:${m.id}`;

                  return (
                    <div key={m.id}>
                      <div className="px-3.5 py-3 tnum">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <ModelFamilyLogo family={m.family} size={16} />
                            <span className="truncate text-[13.5px] font-semibold text-slate-900 dark:text-slate-100">
                              {m.displayName}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono text-[11.5px] text-slate-500 dark:text-slate-400">
                            {formatContextWindow(m.contextWindow)}
                          </span>
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCopy(modelCopyKey, m.id)}
                            className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                          >
                            <span>{m.id}</span>
                            {copiedId === modelCopyKey ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-2.5 w-2.5 opacity-60" />
                            )}
                          </button>
                          {m.protocols.map((proto) => (
                            <span
                              key={proto}
                              className="rounded border border-slate-200 px-1.5 py-[1px] text-[10.5px] text-slate-600 dark:border-slate-700 dark:text-slate-300"
                            >
                              {normalizeProtocolLabel(proto)}
                            </span>
                          ))}
                          {discount && (
                            <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                              约官网 {discount.foldLabel} 折
                            </span>
                          )}
                        </div>

                        {discount?.powerHint && (
                          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                            {discount.powerHint}
                          </div>
                        )}

                        {m.description && (
                          <p className="mt-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                            {m.description}
                          </p>
                        )}

                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[12px]">
                            <span className="text-slate-900 dark:text-slate-100">
                              <span className="font-sans text-[11px] text-slate-400">入 </span>
                              {formatModelPrice(m.inputCnyPerM, unit)}
                            </span>
                            <span className="text-slate-700 dark:text-slate-300">
                              <span className="font-sans text-[11px] text-slate-400">出 </span>
                              {formatModelPrice(m.outputCnyPerM, unit)}
                            </span>
                            {m.cacheReadCnyPerM != null && (
                              <span className="text-emerald-700 dark:text-emerald-400">
                                <span className="font-sans text-[11px] opacity-80">缓 </span>
                                {formatModelPrice(m.cacheReadCnyPerM, unit)}
                              </span>
                            )}
                            <span className="font-sans text-[10.5px] text-slate-400">/{unit}</span>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openModelConfig(m)}
                              className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                            >
                              配端
                            </button>
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() => setExpandedModelId(isExpanded ? null : m.id)}
                              className={`inline-flex min-h-[30px] items-center gap-1 rounded-md border px-2.5 text-[11.5px] font-medium ${
                                isExpanded
                                  ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                                  : "border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                              }`}
                            >
                              代码
                            </button>
                            <Link
                              href={playgroundHref}
                              className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                            >
                              试跑
                            </Link>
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

        {/* Bottom 1-line Flat Strip */}
        <footer className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-200/80 px-3.5 py-2.5 text-[12px] sm:px-4 dark:border-slate-800">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-slate-100">
              <Building2 className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              企业直采与对公开票
            </span>
            <span className="text-slate-500 dark:text-slate-400">团队额度与增值税发票</span>
            <span className="hidden text-slate-300 sm:inline dark:text-slate-700">|</span>
            <span className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-slate-100">
              <Store className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              多渠道上游合作
            </span>
            <span className="text-slate-500 dark:text-slate-400">
              开放合规上游后台对接，对外不暴露渠道
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openUpstreamPartnerInquiry}
              className="inline-flex min-h-[30px] sm:min-h-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              上游合作
            </button>
            <button
              type="button"
              onClick={openEnterpriseInquiry}
              className="inline-flex min-h-[30px] sm:min-h-0 items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11.5px] font-semibold text-white transition-colors hover:bg-blue-700"
            >
              <FileCheck2 className="h-3 w-3" />
              <span>对公 / 开票</span>
            </button>
            <Link href="/business" className="text-[11.5px] font-semibold text-blue-600 hover:underline dark:text-blue-400">
              对公流程 →
            </Link>
            <Link href="/governance" className="text-[11.5px] text-slate-400 hover:text-blue-600">
              透明度说明
            </Link>
          </div>
        </footer>
      </V3WorkspaceFrame>

      {/* Lightweight Status & Live Speed Test Popover */}
      <ApiStatusPopover
        catalogEndpoints={catalog?.apiEndpoints}
        fallbackBaseUrl={baseUrl}
        fallbackRootUrl={anthropicBaseUrl}
      />
    </div>
  );
}
