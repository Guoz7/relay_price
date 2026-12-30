import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import {
  Activity,
  ArrowRight,
  Building2,
  Check,
  Code2,
  Copy,
  FlaskConical,
  Handshake,
  KeyRound,
  LayoutGrid,
  LogIn,
  Plus,
  RotateCcw,
  Search,
  Terminal,
  Users,
  Wallet,
  Zap,
} from "lucide-react";
import { ApiStatusPopover } from "../components/ApiStatusPopover";
import {
  GatewayConsolePanel,
  type GatewayConsoleHandle,
  type GatewayConsoleMeta,
  type SelfApiView,
} from "../components/GatewayConsolePanel";
import { ModelFamilyLogo } from "../components/ModelFamilyLogo";
import {
  DRAWER_SCROLL_AREA,
  SideDrawer,
  SideDrawerTabs,
} from "../components/SideDrawer";
import { normalizePlazaProtocolChip } from "../components/SiteModelPlazaSection";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import {
  V3EmptyState,
  V3KpiStrip,
  V3PageHeader,
  V3SegmentedControl,
  V3Toolbar,
  V3WorkspaceFooter,
  V3WorkspaceFrame,
} from "../components/V3Primitives";
import {
  buildAllClientConfigs,
  inferPreferredClient,
  type PreferredClientId,
} from "../lib/clientConfigTemplates";
import {
  copyTextHonestly,
  fetchGatewayCatalog,
  fetchGatewayStatus,
  GatewayApiError,
  type GatewayCatalogModel,
  type GatewayModelFamily,
  type GatewayModelHeartbeatBucket,
} from "../lib/gatewayClient";
import { fetchGatewayPartnerInfo } from "../lib/api";
import {
  clearPendingPartnerAttribution,
  extractPartnerCodeFromSearch,
  markPendingPartnerUserInitiated,
  PARTNER_UPDATED_EVENT,
  readPendingPartnerAttribution,
  savePendingPartnerAttribution,
  stripPartnerParamsFromSearch,
  type PendingPartnerAttribution,
} from "../lib/partnerAttribution";
import { appStore, useAppStore } from "../lib/store";
import { usePageSeo } from "../lib/usePageSeo";

type PriceUnit = "1M" | "1K";
type FamilyFilter = "all" | GatewayModelFamily;
type SupplyFilter = "all" | "available" | "recruiting";
type ToolShortcut = "all" | "claude_code" | "codex" | "cursor";
type DrawerTab = "client" | "code";
type CodeLang = "curl" | "python" | "node";
type SelfApiRoomId = Exclude<SelfApiView, "overview" | "docs">;

const PRIMARY_FAMILIES: readonly GatewayModelFamily[] = [
  "DeepSeek",
  "GPT",
  "Claude",
  "Gemini",
  "Qwen",
  "GLM",
  "Kimi",
  "MiniMax",
  "Grok",
  "Doubao",
  "Llama",
  "Mistral",
];
const PUBLIC_API_BRAND = "官方自营 API";

const VALID_ROOMS = new Set<SelfApiRoomId>(["models", "keys", "recharge", "usage"]);

function formatCnyShort(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs > 0 && abs < 0.01) return `¥${value.toFixed(4)}`;
  return `¥${value.toFixed(2)}`;
}

function formatLatencyShort(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatCardTelemetryLatency(ms: number | null | undefined): string | null {
  return formatLatencyShort(ms);
}

function formatCacheDiscountLabel(
  cacheReadCnyPerM: number | null,
  inputCnyPerM: number,
): string | null {
  if (
    cacheReadCnyPerM == null ||
    !Number.isFinite(cacheReadCnyPerM) ||
    cacheReadCnyPerM <= 0 ||
    !Number.isFinite(inputCnyPerM) ||
    inputCnyPerM <= 0 ||
    cacheReadCnyPerM >= inputCnyPerM * 0.25
  ) {
    return null;
  }
  const fold = (cacheReadCnyPerM / inputCnyPerM) * 10;
  return fold < 0.5 ? `缓存 ${(fold).toFixed(2)}折` : `缓存 ${fold.toFixed(1)}折`;
}

function ModelHeartbeatBars({
  buckets,
  activeRoutes,
}: {
  buckets: ReadonlyArray<GatewayModelHeartbeatBucket>;
  activeRoutes: number;
}) {
  const padded: Array<GatewayModelHeartbeatBucket | "idle"> = [];
  const missing = Math.max(0, 12 - buckets.length);
  for (let i = 0; i < missing; i++) padded.push("idle");
  for (const b of buckets.slice(-12)) padded.push(b);

  const tip =
    buckets.length > 0
      ? `最近 ${buckets.length} 次网关实调状态柱：绿=正常、橙=偏慢、红=异常、灰=暂无样本`
      : activeRoutes > 0
        ? "主干线路在线，点击右下角「试跑」可发起实时响应抽测"
        : "暂无近期调用样本";

  return (
    <span className="inline-flex items-center gap-[2px]" title={tip} aria-label={tip}>
      {padded.map((state, idx) => {
        const cls =
          state === "ok"
            ? "bg-emerald-500"
            : state === "slow"
              ? "bg-amber-500"
              : state === "fail"
                ? "bg-rose-500"
                : "bg-slate-200 dark:bg-slate-700/80";
        return <span key={idx} className={`h-2.5 w-[3px] rounded-[1px] ${cls}`} />;
      })}
    </span>
  );
}

function parseRoomFromSearch(search: string): SelfApiRoomId | null {
  const params = new URLSearchParams(search);
  const raw = (params.get("tab") || "").trim().toLowerCase();
  if (raw === "wallet") return "recharge";
  if (raw === "logs") return "usage";
  if (raw === "docs" || raw === "quickstart") return "models";
  if (VALID_ROOMS.has(raw as SelfApiRoomId)) return raw as SelfApiRoomId;
  return null;
}

function resolveFallbackOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null") {
    return window.location.origin;
  }
  return "https://agentied.work";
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
  badgeLabel: string;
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

  // For ultra-low overseas relay tiers (< 0.5折 vs USD×7.3, e.g. GPT 0.06倍率 = ¥0.48 vs ¥58.4),
  // show the transparent ¥1=$1 relay multiplier (e.g. "0.06 倍率") instead of misleading "官网 0.1 折".
  if (fold < 0.5) {
    const relayRatio = inputCnyPerM / (officialInputCnyPerM / 7.3);
    const ratioStr = relayRatio >= 0.01 ? relayRatio.toFixed(2) : relayRatio.toFixed(3);
    const badgeLabel = `${ratioStr} 倍率`;
    const powerHint = `官方 ¥${officialInputCnyPerM.toFixed(1)}/M · 自营 ¥${inputCnyPerM}/M`;
    return { foldLabel: ratioStr, badgeLabel, powerHint };
  }

  const foldLabel = fold.toFixed(1);
  const badgeLabel = `官网 ${foldLabel} 折`;

  let powerHint: string | null = null;
  if (
    signedIn &&
    walletBalanceCny != null &&
    Number.isFinite(walletBalanceCny) &&
    walletBalanceCny >= 1
  ) {
    const equiv = Math.floor((walletBalanceCny * officialInputCnyPerM) / inputCnyPerM);
    if (equiv > Math.floor(walletBalanceCny)) {
      powerHint = `输入约抵官方 ¥${equiv.toLocaleString()}`;
    }
  } else {
    const equiv = Math.floor((10 * officialInputCnyPerM) / inputCnyPerM);
    if (equiv > 10) {
      powerHint = `¥10 输入约抵官方 ¥${equiv.toLocaleString()}`;
    }
  }

  return { foldLabel, badgeLabel, powerHint };
}

function buildSdkSnippet(
  lang: CodeLang,
  model: GatewayCatalogModel,
  baseUrl: string,
  anthropicBaseUrl: string,
  apiKey: string | null,
): string {
  const key = apiKey || "sk-你的API密钥";
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const cleanAnthropic = anthropicBaseUrl.replace(/\/+$/, "");
  const messagesOnly = hasProtocol(model, "messages") && !hasProtocol(model, "chat");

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

/**
 * Right Slide-Over Model Detail & Quick-Connect Drawer.
 * Directly reuses existing `SideDrawer` (Radix Sheet), `buildAllClientConfigs` (Setup engine),
 * `ClientConfigModal`, `KeyTesterDrawer`, and `/playground`. Zero duplicate wheels.
 */
function ModelConnectDrawer({
  model,
  onClose,
  baseUrl,
  anthropicBaseUrl,
  brandName,
  ephemeralKey,
  signedIn,
  hasAnyKey,
  creatingKey,
  walletFrozen,
  unit,
  freeDailyCalls,
  isFreeModel,
  discount,
  onQuickCreateKey,
  onOpenFullClientModal,
  onOpenKeyTester,
}: {
  model: GatewayCatalogModel;
  onClose: () => void;
  baseUrl: string;
  anthropicBaseUrl: string;
  brandName: string;
  ephemeralKey: string | null;
  signedIn: boolean;
  hasAnyKey: boolean;
  creatingKey: boolean;
  walletFrozen: boolean;
  unit: PriceUnit;
  freeDailyCalls: number | null;
  isFreeModel: boolean;
  discount: OfficialDiscountInfo | null;
  onQuickCreateKey: () => void;
  onOpenFullClientModal: (client?: PreferredClientId) => void;
  onOpenKeyTester: () => void;
}) {
  const defaultClient = useMemo<PreferredClientId>(
    () =>
      inferPreferredClient({
        model: model.id,
        protocol: hasProtocol(model, "messages") ? "anthropic" : "openai",
      }),
    [model],
  );

  const [drawerTab, setDrawerTab] = useState<DrawerTab>("client");
  const [clientTab, setClientTab] = useState<PreferredClientId>(defaultClient);
  const [codeLang, setCodeLang] = useState<CodeLang>("curl");
  const [copyState, setCopyState] = useState<string | null>(null);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    setClientTab(defaultClient);
    setCopyState(null);
  }, [defaultClient, model.id]);

  useEffect(() => {
    return () => window.clearTimeout(timerRef.current);
  }, []);

  const configs = useMemo(
    () =>
      buildAllClientConfigs({
        origin: anthropicBaseUrl,
        v1Url: baseUrl,
        apiKey: ephemeralKey || "sk-你的API密钥",
        model: model.id,
        providerName: brandName,
        clineProvider: hasProtocol(model, "messages") ? "anthropic" : "openai",
      }),
    [anthropicBaseUrl, baseUrl, ephemeralKey, model, brandName],
  );

  const activeClientSnippet = useMemo(() => {
    switch (clientTab) {
      case "claude_code":
        return { title: "~/.claude/settings.json", content: configs.claudeJson };
      case "codex":
        return { title: "~/.codex/config.toml", content: configs.codexToml };
      case "cursor":
        return { title: "Cursor / Cline OpenAI 覆盖配置", content: configs.cursorSummary };
      case "sdk":
      default:
        return { title: ".env 环境变量", content: configs.dotEnv };
    }
  }, [clientTab, configs]);

  const sdkCode = useMemo(
    () => buildSdkSnippet(codeLang, model, baseUrl, anthropicBaseUrl, ephemeralKey),
    [codeLang, model, baseUrl, anthropicBaseUrl, ephemeralKey],
  );

  const copyWithTag = async (tag: string, text: string) => {
    window.clearTimeout(timerRef.current);
    const ok = await copyTextHonestly(text);
    setCopyState(ok ? tag : `fail:${tag}`);
    timerRef.current = window.setTimeout(() => setCopyState(null), 2000);
  };

  return (
    <SideDrawer
      close={onClose}
      maxWidthClass="max-w-[560px]"
      title={
        <span className="flex flex-wrap items-center gap-2">
          <ModelFamilyLogo family={model.family} size={20} />
          <span>{model.displayName}</span>
          {isFreeModel && freeDailyCalls && (
            <Badge variant="success">每日免费 {freeDailyCalls} 次</Badge>
          )}
          {!isFreeModel &&
            model.marketBenchmark?.savingsVsMedianPct != null &&
            model.marketBenchmark.savingsVsMedianPct >= 15 && (
              <Badge variant="success">
                比全网中位省 {model.marketBenchmark.savingsVsMedianPct}%
              </Badge>
            )}
          {discount && !isFreeModel && (
            <Badge variant="info">{discount.badgeLabel}</Badge>
          )}
        </span>
      }
      subtitle={
        <div className="space-y-2">
          <p className="text-muted-foreground">{model.description}</p>
          <div className="flex flex-wrap items-center gap-2 tnum">
            <button
              type="button"
              onClick={() => void copyWithTag("slug", model.id)}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-[11.5px] font-medium text-foreground hover:border-primary/50 hover:text-primary"
            >
              <span>{model.id}</span>
              {copyState === "slug" ? (
                <Check className="h-3 w-3 text-emerald-600" />
              ) : (
                <Copy className="h-3 w-3 text-muted-foreground" />
              )}
            </button>
            <span className="font-mono text-[11.5px] text-foreground">
              入 <strong>{formatModelPrice(model.inputCnyPerM, unit)}</strong> · 出{" "}
              <strong>{formatModelPrice(model.outputCnyPerM, unit)}</strong>
              {model.cacheReadCnyPerM != null && (
                <> · 缓 {formatModelPrice(model.cacheReadCnyPerM, unit)}</>
              )}
              <span className="text-muted-foreground"> /{unit}</span>
            </span>
            <Badge variant="secondary" className="font-mono text-[10.5px]">
              {formatContextWindow(model.contextWindow)}
            </Badge>
          </div>
          {model.longContextTier && (
            <div className="text-[11px] text-muted-foreground tnum">
              ≤{formatContextWindow(model.longContextTier.thresholdTokens)} 按上方单价 · &gt;
              {formatContextWindow(model.longContextTier.thresholdTokens)} 长上下文 入{" "}
              <span className="font-mono font-medium text-foreground">
                {formatModelPrice(model.longContextTier.inputCnyPerM, unit)}
              </span>{" "}
              / 出{" "}
              <span className="font-mono font-medium text-foreground">
                {formatModelPrice(model.longContextTier.outputCnyPerM, unit)}
              </span>
            </div>
          )}
          {model.marketBenchmark && model.marketBenchmark.stationCount > 0 && (
            <div className="text-[11px] text-muted-foreground tnum">
              标准月估{" "}
              <strong className="font-mono text-foreground">
                ¥{model.marketBenchmark.selfMonthlyCny ?? "—"}
              </strong>
              {model.marketBenchmark.medianMonthlyCny != null && (
                <>
                  {" "}
                  · 全网 {model.marketBenchmark.stationCount.toLocaleString()} 家在售站中位月估{" "}
                  <span className="font-mono">¥{model.marketBenchmark.medianMonthlyCny}</span>
                </>
              )}
            </div>
          )}
        </div>
      }
      tabs={
        <SideDrawerTabs<DrawerTab>
          ariaLabel="模型接入方式"
          active={drawerTab}
          onChange={setDrawerTab}
          items={[
            ["client", "客户端一键配端"],
            ["code", "SDK 代码调用"],
          ]}
        />
      }
      footer={
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                onClose();
                onOpenKeyTester();
              }}
            >
              <Zap className="h-3.5 w-3.5 text-amber-500" />
              <span>在线抽测响应</span>
            </Button>
            <Link
              href={`/playground?mode=byok&model=${encodeURIComponent(model.id)}&rawModel=${encodeURIComponent(model.id)}&baseUrl=${encodeURIComponent(baseUrl)}&name=${encodeURIComponent(brandName)}`}
              onClick={onClose}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-card px-3 text-xs font-medium text-card-foreground shadow-2xs transition-colors hover:bg-accent"
            >
              <FlaskConical className="h-3.5 w-3.5 text-muted-foreground" />
              <span>实测沙盒横评</span>
            </Link>
          </div>
          <Link
            href={`/?q=${encodeURIComponent(model.id)}`}
            onClick={onClose}
            className="text-xs font-medium text-primary hover:underline"
          >
            全网比价 →
          </Link>
        </>
      }
    >
      <div className={`${DRAWER_SCROLL_AREA} space-y-4`}>
        {/* Key Status & 1-Click Generation Banner inside Drawer */}
        {!signedIn ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/65 px-3.5 py-2.5 text-xs">
            <span className="text-muted-foreground">
              共用比价网账号，登录后生成 Key 自动填入配置
            </span>
            <Button
              type="button"
              variant="primary"
              size="xs"
              onClick={() => appStore.setAuthModalOpen(true)}
            >
              <LogIn className="h-3 w-3" />
              <span>登录领 Key</span>
            </Button>
          </div>
        ) : !hasAnyKey ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-300/80 bg-emerald-50/70 px-3.5 py-2.5 text-xs dark:border-emerald-800 dark:bg-emerald-950/35">
            <span className="text-emerald-900 dark:text-emerald-200">
              还没有密钥，点右侧当场生成并自动填入下方配置
            </span>
            <Button
              type="button"
              variant="primary"
              size="xs"
              disabled={creatingKey || walletFrozen}
              onClick={onQuickCreateKey}
            >
              <Plus className="h-3 w-3" />
              <span>{creatingKey ? "生成中…" : "一键生成 Key"}</span>
            </Button>
          </div>
        ) : ephemeralKey ? (
          <div className="rounded-lg border border-emerald-300/80 bg-emerald-50/70 px-3.5 py-2 text-xs font-medium text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/35 dark:text-emerald-200">
            ✓ 已自动填入你刚创建的密钥，复制下方配置即可直接运行
          </div>
        ) : null}

        {drawerTab === "client" ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <V3SegmentedControl<PreferredClientId>
                ariaLabel="选择编程客户端"
                value={clientTab}
                onChange={setClientTab}
                options={[
                  { value: "claude_code", label: "Claude Code" },
                  { value: "codex", label: "Codex CLI" },
                  { value: "cursor", label: "Cursor / Cline" },
                  { value: "sdk", label: ".env 通用" },
                ]}
              />
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  onClose();
                  onOpenFullClientModal(clientTab);
                }}
              >
                <Terminal className="h-3 w-3" />
                <span>一键脚本 / 深链导入</span>
              </Button>
            </div>

            <div className="overflow-hidden rounded-lg border border-border">
              <div className="flex items-center justify-between border-b border-border bg-muted/65 px-3 py-1.5 text-[11.5px]">
                <span className="font-mono font-medium text-muted-foreground">
                  {activeClientSnippet.title}
                </span>
                <button
                  type="button"
                  onClick={() => void copyWithTag("client", activeClientSnippet.content)}
                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                >
                  {copyState === "client" ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-600" />
                      <span className="text-emerald-600">已复制</span>
                    </>
                  ) : copyState === "fail:client" ? (
                    <span className="text-destructive">复制失败</span>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>复制配置</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="overflow-x-auto bg-slate-950 p-3.5 font-mono text-[11.5px] leading-relaxed text-slate-100">
                <code>{activeClientSnippet.content}</code>
              </pre>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {/* Dual Protocol Endpoints */}
            <div className="grid grid-cols-1 gap-2">
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/55 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <div className="text-[10.5px] text-muted-foreground">OpenAI 兼容 Base URL</div>
                  <div className="truncate font-mono font-semibold text-foreground">{baseUrl}</div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => void copyWithTag("ep-oai", baseUrl)}
                >
                  {copyState === "ep-oai" ? "已复制" : "复制"}
                </Button>
              </div>
              {hasProtocol(model, "messages") && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/55 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <div className="text-[10.5px] text-muted-foreground">
                      Anthropic 原生 Base URL（Claude Code）
                    </div>
                    <div className="truncate font-mono font-semibold text-foreground">
                      {anthropicBaseUrl}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void copyWithTag("ep-ant", anthropicBaseUrl)}
                  >
                    {copyState === "ep-ant" ? "已复制" : "复制"}
                  </Button>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <V3SegmentedControl<CodeLang>
                ariaLabel="选择语言"
                value={codeLang}
                onChange={setCodeLang}
                options={[
                  { value: "curl", label: "cURL" },
                  { value: "python", label: "Python" },
                  { value: "node", label: "Node.js" },
                ]}
              />
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void copyWithTag("sdk", sdkCode)}
              >
                {copyState === "sdk" ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-600" />
                    <span>已复制</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>复制代码</span>
                  </>
                )}
              </Button>
            </div>

            <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-3.5 font-mono text-[11.5px] leading-relaxed text-slate-100">
              <code>{sdkCode}</code>
            </pre>
          </div>
        )}
      </div>
    </SideDrawer>
  );
}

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
    title: "官方自营 API · 人民币 1:1 模型广场与按量直连 | AI中转站比价",
    description:
      "AI中转站比价官方自营 API 模型广场，共用当前比价网账号免重登，一把 Key 直连 DeepSeek、Claude、GPT 主力模型，人民币 1:1 结算，余额永不过期，报错零扣费。",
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
  const [supplyFilter, setSupplyFilter] = useState<SupplyFilter>("all");
  const [tool, setTool] = useState<ToolShortcut>("all");
  const [unit, setUnit] = useState<PriceUnit>("1M");
  const [query, setQuery] = useState("");
  const [drawerModelId, setDrawerModelId] = useState<string | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyFailedId, setCopyFailedId] = useState<string | null>(null);
  const [activePartner, setActivePartner] = useState<PendingPartnerAttribution | null>(() =>
    readPendingPartnerAttribution(),
  );
  const copyTimerRef = useRef<number | undefined>(undefined);
  const handledPayOrderRef = useRef<string | null>(null);

  // Strictly scoped to /api (?partner= / ?invite= / ?code= / ?aff= / ?ref= excluding reserved words):
  // verifies partner code, issues HMAC landing token, displays honest disclosure, and clears on leave/login/error.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (signedIn) {
      clearPendingPartnerAttribution();
      setActivePartner(null);
      return;
    }
    const rawSearch = routeSearch || window.location.search;
    const code = extractPartnerCodeFromSearch(rawSearch);
    if (!code) {
      setActivePartner(readPendingPartnerAttribution());
      return;
    }
    let cancelled = false;
    void fetchGatewayPartnerInfo(code)
      .then((res) => {
        if (cancelled) return;
        if (res.valid && res.partner) {
          const item: PendingPartnerAttribution = {
            code: res.partner.code,
            displayName: res.partner.displayName,
            attributionWindowDays: res.partner.attributionWindowDays,
            landingToken: res.partner.landingToken,
            entryMode: "link",
            sourcePath: "/api",
            capturedAt: new Date().toISOString(),
            expiresAtMs: Date.now() + 30 * 60_000,
            userInitiated: false,
          };
          savePendingPartnerAttribution(item);
          setActivePartner(item);
        } else {
          clearPendingPartnerAttribution();
          setActivePartner(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          clearPendingPartnerAttribution();
          setActivePartner(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [routeSearch, signedIn]);

  // Keep banner synced if user enters/clears invite code inside AuthModal, and clear on leaving /api.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onUpdate = () => setActivePartner(readPendingPartnerAttribution());
    window.addEventListener(PARTNER_UPDATED_EVENT, onUpdate);
    return () => {
      window.removeEventListener(PARTNER_UPDATED_EVENT, onUpdate);
      clearPendingPartnerAttribution();
    };
  }, []);

  const dismissPartnerAttribution = () => {
    clearPendingPartnerAttribution();
    setActivePartner(null);
    if (typeof window === "undefined") return;
    const qs = stripPartnerParamsFromSearch(window.location.search);
    setLocation(`/api${qs ? `?${qs}` : ""}`, { replace: true });
  };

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

  // Preserve 100% compatibility with EPay return URL (/api?pay_order=...) and AccountMenu deep links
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

  const statusQ = useQuery({
    queryKey: ["gateway", "status"],
    queryFn: fetchGatewayStatus,
    staleTime: 30_000,
    retry: 1,
  });

  const catalog = catalogQ.data;
  const gatewayStatus = statusQ.data;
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
    return Array.from(map.values()).sort((a, b) => {
      const aRec = a.supplyStatus === "recruiting" ? 1 : 0;
      const bRec = b.supplyStatus === "recruiting" ? 1 : 0;
      if (aRec !== bRec) return aRec - bRec;
      return a.sortOrder - b.sortOrder || a.id.localeCompare(b.id, "en");
    });
  }, [catalog?.models]);

  const availableModelsCount = useMemo(
    () => allModels.filter((m) => m.supplyStatus !== "recruiting").length,
    [allModels],
  );
  const recruitingModelsCount = useMemo(
    () => allModels.filter((m) => m.supplyStatus === "recruiting").length,
    [allModels],
  );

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
    const otherCnt = familyCounts.get("Other") ?? 0;
    if (otherCnt > 0) {
      opts.push({ value: "Other", label: "其他", count: otherCnt });
    }
    return opts;
  }, [allModels.length, familyCounts]);

  const filteredModels = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return allModels.filter((m) => {
      const isRec = m.supplyStatus === "recruiting";
      if (supplyFilter === "available" && isRec) return false;
      if (supplyFilter === "recruiting" && !isRec) return false;
      if (family !== "all" && m.family !== family) return false;
      if (tool === "claude_code" && !hasProtocol(m, "messages") && m.family !== "Claude") return false;
      if (tool === "codex" && !hasProtocol(m, "responses") && m.family !== "GPT") return false;
      if (tool === "cursor" && !hasProtocol(m, "chat")) return false;
      if (needle) {
        const hay = `${m.id} ${m.displayName} ${m.family} ${m.description} ${m.recruitNote ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [allModels, supplyFilter, family, tool, query]);

  const hasFilters =
    family !== "all" || supplyFilter !== "all" || tool !== "all" || query.trim().length > 0;
  const defaultModel =
    filteredModels.find((m) => m.supplyStatus !== "recruiting") ??
    allModels.find((m) => m.supplyStatus !== "recruiting") ??
    allModels[0];
  const activeDrawerModel = useMemo(
    () =>
      drawerModelId
        ? allModels.find((m) => m.id === drawerModelId && m.supplyStatus !== "recruiting") ?? null
        : null,
    [allModels, drawerModelId],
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
    }, 2000);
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

  const openModelTester = (model: GatewayCatalogModel) => {
    const isAnthropic = hasProtocol(model, "messages") && !hasProtocol(model, "chat");
    let domainHost = "agentied.work";
    try {
      domainHost = new URL(baseUrl).host || "agentied.work";
    } catch {
      // keep fallback host
    }
    appStore.openKeyTester(
      domainHost,
      brandName,
      isAnthropic ? anthropicBaseUrl : baseUrl,
      {
        model: model.id,
        rawModel: model.id,
        protocol: isAnthropic ? "anthropic" : "openai",
      },
    );
  };

  const handleConfigureKey = (apiKey: string) => {
    openModelConfig(defaultModel, apiKey || undefined);
  };

  const openEnterpriseInquiry = () => {
    appStore.openInquiryModal("enterprise", "官方自营 API · 团队采购与对公开票");
  };

  const openSupplierRecruit = (model?: GatewayCatalogModel) => {
    const ctx = model
      ? `源头供货招商 · ${model.displayName} (${model.id})${
          model.marketBenchmark?.stationCount
            ? ` · 全网${model.marketBenchmark.stationCount}站收录`
            : ""
        }`
      : "源头供货招商 · 一手高并发号池直连入驻";
    appStore.openInquiryModal("business", ctx);
  };

  const openTeamKeyManager = () => {
    if (!signedIn) {
      appStore.openAuthGate("登录后即可为团队成员创建独立限额与模型白名单子 Key", "login");
      return;
    }
    selectRoom("keys");
  };

  const resetFilters = () => {
    setFamily("all");
    setSupplyFilter("all");
    setTool("all");
    setQuery("");
  };

  const handleSelectView = (next: SelfApiView) => {
    if (next === "overview" || next === "docs") {
      selectRoom("models");
      return;
    }
    selectRoom(next);
  };

  const showSearchBox = allModels.length > 9;
  const freeCampaign = catalog?.freeCampaign ?? null;
  const multiChannelActive = catalog?.multiChannelActive === true;
  const marketSummary = catalog?.marketSummary ?? null;
  const freeCampaignLabel = freeCampaign
    ? `每日免费 ${freeCampaign.dailyCalls} 次 ${freeCampaign.modelDisplayName}`
    : null;
  const hasAnyKey = signedIn && (consoleMeta.keyCount > 0 || Boolean(ephemeralKey));
  const isZeroKey = signedIn && consoleMeta.keysLoaded && consoleMeta.keyCount === 0;

  const maxMarketSavingsPct = useMemo(() => {
    let best = 0;
    for (const m of allModels) {
      const pct = m.marketBenchmark?.savingsVsMedianPct ?? 0;
      if (pct > best) best = pct;
    }
    return best > 0 ? best : null;
  }, [allModels]);

  const activeFamilyCount = useMemo(() => {
    let cnt = 0;
    for (const v of familyCounts.values()) {
      if (v > 0) cnt += 1;
    }
    return cnt;
  }, [familyCounts]);

  const modelsContent = (
    <section aria-label="模型广场">
      {/* Unified V3Toolbar matching /free, /setup, /playground, /verify */}
      {allModels.length > 0 && (
        <V3Toolbar>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <V3SegmentedControl<SupplyFilter>
              ariaLabel="按供货状态筛选"
              value={supplyFilter}
              onChange={setSupplyFilter}
              options={[
                { value: "all", label: "全部", count: allModels.length },
                { value: "available", label: "直连在售", count: availableModelsCount },
                ...(recruitingModelsCount > 0
                  ? [{ value: "recruiting" as const, label: "源头招商", count: recruitingModelsCount }]
                  : []),
              ]}
            />
            <V3SegmentedControl<FamilyFilter>
              ariaLabel="按厂商筛选"
              value={family}
              onChange={setFamily}
              options={familyOptions}
            />
            <V3SegmentedControl<ToolShortcut>
              ariaLabel="按编程工具筛选"
              value={tool}
              onChange={setTool}
              options={[
                { value: "all", label: "全部工具" },
                { value: "claude_code", label: "Claude Code" },
                { value: "codex", label: "Codex CLI" },
                { value: "cursor", label: "Cursor" },
              ]}
            />
            {showSearchBox && (
              <div className="relative min-w-[155px] sm:w-[190px]">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜模型名或 ID…"
                  aria-label="搜索模型"
                  className="h-7.5 w-full rounded-md border border-input bg-card pr-2.5 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
                />
              </div>
            )}
            {hasFilters && (
              <Button type="button" variant="ghost" size="xs" onClick={resetFilters}>
                <RotateCcw className="h-3 w-3" />
                <span>重置</span>
              </Button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => openSupplierRecruit()}
              title="拥有官方大客户折扣、Vertex/Bedrock 或一手高并发号池？欢迎自荐供货"
            >
              <Handshake className="h-3 w-3 text-amber-600 dark:text-amber-400" />
              <span>我有源头供货</span>
            </Button>
            <V3SegmentedControl<PriceUnit>
              ariaLabel="计价单位"
              value={unit}
              onChange={setUnit}
              options={[
                { value: "1M", label: "元 / 1M" },
                { value: "1K", label: "元 / 1K" },
              ]}
            />
          </div>
        </V3Toolbar>
      )}

      {/* Recessed Plaza Stage inside unified V3WorkspaceFrame for crisp card lift */}
      <div className="bg-muted/35 p-3.5 sm:p-4">
        {catalogQ.isPending && !catalog ? (
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((idx) => (
              <Card key={idx} className="h-[212px] animate-pulse bg-card/80 p-4" />
            ))}
          </div>
        ) : catalogQ.isError && !catalog ? (
          <V3EmptyState
            tone="amber"
            title="暂时无法加载模型广场"
            description={
              catalogQ.error instanceof GatewayApiError
                ? catalogQ.error.message
                : "服务暂时繁忙，请稍后重试。"
            }
            action={
              <Button type="button" variant="primary" size="sm" onClick={() => void catalogQ.refetch()}>
                重新加载
              </Button>
            }
          />
        ) : filteredModels.length === 0 ? (
          <V3EmptyState
            title="暂无匹配模型"
            description={hasFilters ? "可放宽筛选条件查看全部在售主力模型。" : "当前暂无可用模型。"}
            action={
              hasFilters && (
                <Button type="button" variant="outline" size="sm" onClick={resetFilters}>
                  显示全部模型
                </Button>
              )
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
            {filteredModels.map((m) => {
              const isRecruiting = m.supplyStatus === "recruiting";
              const discount = !isRecruiting
                ? computeOfficialDiscount(
                    m.inputCnyPerM,
                    m.officialInputCnyPerM,
                    signedIn,
                    walletBalanceCny,
                  )
                : null;
              const isFreeModel =
                !isRecruiting && Boolean(freeCampaign && freeCampaign.modelId === m.id);
              const modelCopyKey = `card:${m.id}`;
              const officialSavePct =
                !isRecruiting &&
                m.officialInputCnyPerM != null &&
                m.officialInputCnyPerM > 0 &&
                m.inputCnyPerM < m.officialInputCnyPerM
                  ? Math.max(
                      1,
                      Math.round(
                        ((m.officialInputCnyPerM - m.inputCnyPerM) / m.officialInputCnyPerM) * 100,
                      ),
                    )
                  : null;

              if (isRecruiting) {
                return (
                  <Card
                    key={m.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`提交 ${m.displayName} 源头供货自荐`}
                    onClick={() => openSupplierRecruit(m)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openSupplierRecruit(m);
                      }
                    }}
                    className="group relative flex cursor-pointer flex-col justify-between overflow-hidden border-dashed border-amber-300/90 bg-card/90 transition-all duration-150 hover:-translate-y-0.5 hover:border-amber-500 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-amber-700/60 dark:hover:border-amber-500/80"
                  >
                    <div className="p-4 pb-3">
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <span className="flex h-9.5 w-9.5 shrink-0 items-center justify-center rounded-xl border border-dashed border-border bg-muted/60 opacity-85">
                            <ModelFamilyLogo family={m.family} size={20} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <h2 className="truncate text-[15px] font-bold tracking-tight text-foreground transition-colors group-hover:text-amber-700 dark:group-hover:text-amber-300">
                              {m.displayName}
                            </h2>
                            <span className="mt-0.5 inline-block truncate font-mono text-[11.5px] text-muted-foreground">
                              {m.id}
                            </span>
                          </div>
                        </div>

                        <Badge variant="warning" className="shrink-0">
                          暂未开放 · 源头招商
                        </Badge>
                      </div>

                      {m.description && (
                        <p className="mt-2 line-clamp-1 text-[12px] text-muted-foreground">
                          {m.description}
                        </p>
                      )}

                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md bg-secondary px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-secondary-foreground tnum">
                          {formatContextWindow(m.contextWindow)} 上下文
                        </span>
                        <span className="rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-800 dark:text-amber-300">
                          仅招一手高并发源头
                        </span>
                      </div>
                    </div>

                    <div className="border-y border-dashed border-border/85 bg-muted/35 tnum">
                      <div className="grid grid-cols-3 divide-x divide-border/75 py-2 text-center">
                        <div className="px-2">
                          <div className="text-[10.5px] text-muted-foreground">全网在售收录</div>
                          <div className="mt-0.5 font-mono text-[13.5px] font-bold text-foreground">
                            {m.marketBenchmark && m.marketBenchmark.stationCount > 0
                              ? `${m.marketBenchmark.stationCount.toLocaleString()} 站`
                              : "高热需求"}
                          </div>
                        </div>
                        <div className="px-2">
                          <div className="text-[10.5px] text-muted-foreground">全网中位月估</div>
                          <div className="mt-0.5 font-mono text-[13.5px] font-bold text-foreground">
                            {m.marketBenchmark?.medianMonthlyCny != null
                              ? `¥${m.marketBenchmark.medianMonthlyCny}`
                              : "待源头报价"}
                          </div>
                        </div>
                        <div className="px-2">
                          <div className="text-[10.5px] text-muted-foreground">
                            官方输入 /{unit}
                          </div>
                          <div className="mt-0.5 font-mono text-[13.5px] font-semibold text-muted-foreground">
                            {m.officialInputCnyPerM != null
                              ? formatModelPrice(m.officialInputCnyPerM, unit)
                              : "—"}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="border-b border-border/75 bg-card px-3.5 py-2 text-[11px] text-muted-foreground">
                      <div className="line-clamp-1">
                        {m.recruitNote ||
                          "价格或稳定并发量未达自营标准暂不开放，诚招官方大客户折扣或一手号池源头直供"}
                      </div>
                    </div>

                    <div
                      className="flex items-center justify-between gap-2 px-3.5 py-2 text-[11.5px]"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Link
                        href={`/?q=${encodeURIComponent(m.id)}`}
                        className="min-w-0 truncate text-muted-foreground hover:text-primary hover:underline"
                      >
                        去比价榜选现成站 →
                      </Link>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => openSupplierRecruit(m)}
                        className="border-amber-300 text-amber-800 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-300 dark:hover:bg-amber-950/40"
                      >
                        <Handshake className="h-3 w-3" />
                        <span>源头供货自荐</span>
                        <ArrowRight className="h-2.5 w-2.5 opacity-75" />
                      </Button>
                    </div>
                  </Card>
                );
              }

              return (
                <Card
                  key={m.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`打开 ${m.displayName} 接入抽屉`}
                  onClick={() => setDrawerModelId(m.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setDrawerModelId(m.id);
                    }
                  }}
                  className={`group relative flex cursor-pointer flex-col justify-between overflow-hidden transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isFreeModel
                      ? "border-emerald-400/80 ring-1 ring-emerald-500/15 hover:border-emerald-500 dark:border-emerald-500/50"
                      : "hover:border-primary/50"
                  }`}
                >
                  {isFreeModel && (
                    <div className="h-1 w-full bg-emerald-500" aria-hidden="true" />
                  )}

                  {/* Card Top: Brand Avatar + Title + Copy Slug + Badge */}
                  <div className="p-4 pb-3">
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <span className="flex h-9.5 w-9.5 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/75">
                          <ModelFamilyLogo family={m.family} size={20} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <h2 className="truncate text-[15px] font-bold tracking-tight text-foreground transition-colors group-hover:text-primary">
                            {m.displayName}
                          </h2>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleCopy(modelCopyKey, m.id);
                            }}
                            title="点击复制模型 ID"
                            className="mt-0.5 inline-flex max-w-full items-center gap-1 rounded px-1 -ml-1 font-mono text-[11.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          >
                            <span className="truncate">{m.id}</span>
                            {copiedId === modelCopyKey ? (
                              <Check className="h-3 w-3 shrink-0 text-emerald-600" />
                            ) : (
                              <Copy className="h-2.5 w-2.5 shrink-0 opacity-60" />
                            )}
                            {copyFailedId === modelCopyKey && (
                              <span className="font-sans text-[10.5px] text-destructive">失败</span>
                            )}
                          </button>
                        </div>
                      </div>

                      {isFreeModel && freeCampaign ? (
                        <Badge variant="success" className="shrink-0">
                          每日免费 {freeCampaign.dailyCalls} 次
                        </Badge>
                      ) : m.marketBenchmark?.savingsVsMedianPct != null &&
                        m.marketBenchmark.savingsVsMedianPct >= 15 ? (
                        <Badge
                          variant="success"
                          className="shrink-0"
                          title={`按全站统一月工作量（3.6M 输入 + 0.9M 输出，50% 缓存）对比全网 ${m.marketBenchmark.stationCount.toLocaleString()} 家在售站中位数`}
                        >
                          比全网中位省 {m.marketBenchmark.savingsVsMedianPct}%
                        </Badge>
                      ) : m.family === "Claude" && discount ? (
                        <Badge variant="info" className="shrink-0">
                          满血官线 · {discount.badgeLabel}
                        </Badge>
                      ) : discount ? (
                        <Badge variant="info" className="shrink-0">
                          {discount.badgeLabel}
                        </Badge>
                      ) : null}
                    </div>

                    {m.description && (
                      <p className="mt-2 line-clamp-1 text-[12px] text-muted-foreground">
                        {m.description}
                      </p>
                    )}

                    {/* Context + Shared Plaza Protocol Chips + Cache Discount Chip */}
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="rounded-md bg-secondary px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-secondary-foreground tnum">
                        {formatContextWindow(m.contextWindow)} 上下文
                      </span>
                      {m.protocols.map((proto) => {
                        const chip = normalizePlazaProtocolChip(
                          proto.toLowerCase() === "messages" ? "anthropic" : proto,
                        );
                        return (
                          <span
                            key={proto}
                            title={chip.tip}
                            className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${chip.cls}`}
                          >
                            {chip.label}
                          </span>
                        );
                      })}
                      {(() => {
                        const cacheTag = formatCacheDiscountLabel(m.cacheReadCnyPerM, m.inputCnyPerM);
                        return cacheTag ? (
                          <span
                            title="命中上下文缓存时的输入计费折扣"
                            className="rounded-md bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-700 tnum dark:text-emerald-300"
                          >
                            {cacheTag}
                          </span>
                        ) : null;
                      })()}
                    </div>
                  </div>

                  {/* Card Middle 1: Recessed 3-Column Tabular Price Triad + Long-Context Tier Note */}
                  <div className="border-y border-border/85 bg-muted/45 tnum">
                    {isFreeModel && freeCampaign && (
                      <div className="border-b border-emerald-200/70 bg-emerald-50/80 px-3.5 py-1 text-[11px] font-semibold text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300">
                        今日前 {freeCampaign.dailyCalls} 次 ¥0 免充直连 · 超出按下方单价
                      </div>
                    )}
                    <div className="grid grid-cols-3 divide-x divide-border/80 py-2 text-center">
                      <div className="px-2">
                        <div className="text-[10.5px] text-muted-foreground">
                          {m.longContextTier
                            ? `输入 ≤${formatContextWindow(m.longContextTier.thresholdTokens)}`
                            : `输入 /${unit}`}
                        </div>
                        <div className="mt-0.5 font-mono text-[14px] font-bold text-foreground">
                          {formatModelPrice(m.inputCnyPerM, unit)}
                        </div>
                      </div>
                      <div className="px-2">
                        <div className="text-[10.5px] text-muted-foreground">
                          {m.longContextTier
                            ? `输出 ≤${formatContextWindow(m.longContextTier.thresholdTokens)}`
                            : `输出 /${unit}`}
                        </div>
                        <div className="mt-0.5 font-mono text-[14px] font-bold text-foreground">
                          {formatModelPrice(m.outputCnyPerM, unit)}
                        </div>
                      </div>
                      <div className="px-2">
                        <div className="text-[10.5px] text-muted-foreground">缓存命中</div>
                        <div className="mt-0.5 font-mono text-[13.5px] font-semibold text-emerald-700 dark:text-emerald-400">
                          {m.cacheReadCnyPerM != null
                            ? formatModelPrice(m.cacheReadCnyPerM, unit)
                            : "—"}
                        </div>
                      </div>
                    </div>
                    {m.longContextTier && (
                      <div className="border-t border-border/75 bg-muted/70 px-3.5 py-1 text-[10.5px] text-muted-foreground">
                        &gt;{formatContextWindow(m.longContextTier.thresholdTokens)} 长上下文：入{" "}
                        <span className="font-mono font-semibold text-foreground">
                          {formatModelPrice(m.longContextTier.inputCnyPerM, unit)}
                        </span>{" "}
                        · 出{" "}
                        <span className="font-mono font-semibold text-foreground">
                          {formatModelPrice(m.longContextTier.outputCnyPerM, unit)}
                        </span>
                        {m.longContextTier.cacheReadCnyPerM != null && (
                          <>
                            {" "}
                            · 缓{" "}
                            <span className="font-mono text-foreground">
                              {formatModelPrice(m.longContextTier.cacheReadCnyPerM, unit)}
                            </span>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Card Middle 2: Real Market Benchmark Coordinate & Live Telemetry Heartbeat */}
                  <div className="space-y-1.5 border-b border-border/75 bg-card px-3.5 py-2 text-[11px] tnum">
                    <div className="flex items-center justify-between gap-2">
                      {m.marketBenchmark &&
                      m.marketBenchmark.stationCount > 0 &&
                      m.marketBenchmark.savingsVsMedianPct != null ? (
                        <span className="min-w-0 truncate text-muted-foreground">
                          月估{" "}
                          <strong className="font-mono font-semibold text-foreground">
                            ¥{m.marketBenchmark.selfMonthlyCny ?? "—"}
                          </strong>
                          {m.marketBenchmark.medianMonthlyCny != null && (
                            <>
                              {" "}
                              <span className="text-muted-foreground/80">
                                vs 全网 {m.marketBenchmark.stationCount.toLocaleString()} 站中位 ¥
                                {m.marketBenchmark.medianMonthlyCny}
                              </span>
                            </>
                          )}
                        </span>
                      ) : officialSavePct != null ? (
                        <span className="min-w-0 truncate text-muted-foreground">
                          原生满血官线 ·{" "}
                          <strong className="font-semibold text-emerald-700 dark:text-emerald-400">
                            较官方直连省 {officialSavePct}%
                          </strong>
                          {m.marketBenchmark && m.marketBenchmark.stationCount > 0 && (
                            <span className="text-muted-foreground/80">
                              {" "}
                              （全网 {m.marketBenchmark.stationCount.toLocaleString()} 站收录）
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="min-w-0 truncate text-muted-foreground">
                          月估{" "}
                          <strong className="font-mono font-semibold text-foreground">
                            ¥{m.marketBenchmark?.selfMonthlyCny ?? "—"}
                          </strong>{" "}
                          · 人民币 1:1 实扣
                        </span>
                      )}

                      {discount && (
                        <span className="shrink-0 font-mono text-[10.5px] font-medium text-primary dark:text-blue-300">
                          {discount.badgeLabel}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <ModelHeartbeatBars
                          buckets={m.telemetry?.recentBuckets ?? []}
                          activeRoutes={m.telemetry?.activeRouteCount ?? 1}
                        />
                        {m.telemetry &&
                        m.telemetry.calls24h > 0 &&
                        m.telemetry.successRate24hPct != null ? (
                          <span className="truncate text-muted-foreground">
                            24h{" "}
                            <strong
                              className={`font-mono font-semibold ${
                                m.telemetry.successRate24hPct >= 95
                                  ? "text-emerald-700 dark:text-emerald-400"
                                  : m.telemetry.successRate24hPct >= 85
                                    ? "text-foreground"
                                    : "text-amber-600 dark:text-amber-400"
                              }`}
                            >
                              {m.telemetry.successRate24hPct}%
                            </strong>
                            {formatCardTelemetryLatency(m.telemetry.avgTtftMs24h) && (
                              <> · {formatCardTelemetryLatency(m.telemetry.avgTtftMs24h)}</>
                            )}
                          </span>
                        ) : m.telemetry && m.telemetry.recentBuckets.length > 0 ? (
                          <span className="truncate text-muted-foreground">
                            近期巡检正常 · 报错 0 扣费
                          </span>
                        ) : (
                          <span className="truncate text-muted-foreground">
                            直连在线 · 支持一键抽测
                          </span>
                        )}
                      </div>

                      <span className="shrink-0 text-[10.5px] text-muted-foreground">
                        {m.telemetry && m.telemetry.activeRouteCount >= 2
                          ? `${m.telemetry.activeRouteCount} 线容灾`
                          : "报错0扣费"}
                      </span>
                    </div>
                  </div>

                  {/* Card Footer: Purchasing Power / Full Market Compare Link + Actions */}
                  <div
                    className="flex items-center justify-between gap-2 px-3.5 py-2 text-[11.5px]"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="min-w-0 truncate text-muted-foreground tnum">
                      {discount?.powerHint ? (
                        <Link
                          href={`/?q=${encodeURIComponent(m.id)}`}
                          className="hover:text-primary hover:underline"
                          title="点击跳去选站榜查看全网各站在该模型上的公开报价"
                        >
                          {discount.powerHint} · 比价 →
                        </Link>
                      ) : (
                        <Link
                          href={`/?q=${encodeURIComponent(m.id)}`}
                          className="hover:text-primary hover:underline"
                        >
                          全网比价 →
                        </Link>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => openModelTester(m)}
                        title="打开右侧在线抽测抽屉"
                      >
                        <Zap className="h-3 w-3 text-amber-500" />
                        <span>试跑</span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => openModelConfig(m)}
                      >
                        <Terminal className="h-3 w-3 text-muted-foreground" />
                        <span>配端</span>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="xs"
                        onClick={() => setDrawerModelId(m.id)}
                      >
                        <Code2 className="h-3 w-3" />
                        <span>代码</span>
                        <ArrowRight className="h-2.5 w-2.5 opacity-70" />
                      </Button>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );

  return (
    <>
      <V3WorkspaceFrame className="min-w-0 mb-10">
        <V3PageHeader
          leading={
            <V3SegmentedControl<SelfApiRoomId>
              ariaLabel="自营 API 视图"
              value={activeRoom}
              onChange={selectRoom}
              options={[
                {
                  value: "models",
                  label: "模型广场",
                  count: availableModelsCount > 0 ? availableModelsCount : undefined,
                  icon: <LayoutGrid className="h-3 w-3" />,
                },
                {
                  value: "keys",
                  label: "API 密钥",
                  count: signedIn && consoleMeta.keyCount > 0 ? consoleMeta.keyCount : undefined,
                  icon: <KeyRound className="h-3 w-3" />,
                },
                {
                  value: "recharge",
                  label: "钱包充值",
                  icon: <Wallet className="h-3 w-3" />,
                },
                {
                  value: "usage",
                  label: "调用明细",
                  icon: <Activity className="h-3 w-3" />,
                },
              ]}
            />
          }
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>{PUBLIC_API_BRAND}</span>
              <Badge variant="secondary">人民币 1:1</Badge>
              {freeCampaignLabel && (
                <Badge variant="success">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                  <span>{freeCampaignLabel}</span>
                </Badge>
              )}
            </span>
          }
          subtitle={`比价网同账号直连 · 同一把 Key 通用全系主力模型 · 余额永不过期 · 报错零扣费${multiChannelActive ? " · 多线路自动容灾" : ""}`}
          actions={
            !signedIn ? (
              <>
                <Button type="button" variant="outline" size="sm" onClick={() => openModelConfig()}>
                  <Terminal className="h-3.5 w-3.5 text-muted-foreground" />
                  <span>10秒配端</span>
                </Button>
                {activeRoom === "models" && (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() =>
                      appStore.openAuthGate("登录后免充值领取自营 API Key 与每日免费调用额度", "login")
                    }
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>登录免费领 Key</span>
                  </Button>
                )}
              </>
            ) : isZeroKey ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={consoleMeta.walletFrozen}
                  onClick={() => consoleRef.current?.openRecharge()}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>充值</span>
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={consoleMeta.creatingKey || consoleMeta.walletFrozen}
                  onClick={() => consoleRef.current?.quickCreateFirstKey()}
                >
                  <Zap className="h-3.5 w-3.5 fill-current" />
                  <span>{consoleMeta.creatingKey ? "生成中…" : "一键生成第一把 Key"}</span>
                </Button>
              </>
            ) : (
              <>
                <Button type="button" variant="outline" size="sm" onClick={() => openModelConfig()}>
                  <Terminal className="h-3.5 w-3.5 text-muted-foreground" />
                  <span>10秒配端</span>
                </Button>
                <Link
                  href={`/playground?mode=byok&baseUrl=${encodeURIComponent(baseUrl)}&name=${encodeURIComponent(PUBLIC_API_BRAND)}`}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-card px-3 text-xs font-medium text-card-foreground shadow-2xs transition-colors hover:bg-accent"
                >
                  <FlaskConical className="h-3.5 w-3.5 text-muted-foreground" />
                  <span>实测沙盒</span>
                </Link>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={consoleMeta.walletFrozen}
                  onClick={() => consoleRef.current?.openRecharge()}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>充值余额</span>
                </Button>
              </>
            )
          }
          meta={
            <>
              <button
                type="button"
                onClick={() => void handleCopy("top-endpoint", baseUrl)}
                title="点击复制 OpenAI 兼容接口地址"
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/70 px-2 py-0.5 font-mono text-[11.5px] font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
              >
                <span>{baseUrl}</span>
                {copiedId === "top-endpoint" ? (
                  <Check className="h-3 w-3 text-emerald-600" />
                ) : (
                  <Copy className="h-3 w-3 text-muted-foreground" />
                )}
                {copiedId === "top-endpoint" && (
                  <span className="font-sans text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                    已复制
                  </span>
                )}
                {copyFailedId === "top-endpoint" && (
                  <span className="font-sans text-[11px] font-semibold text-destructive">失败</span>
                )}
              </button>

              {signedIn ? (
                <>
                  <span className="inline-flex items-center gap-1">
                    <span>可用余额</span>
                    <strong className="font-mono text-[13px] font-bold text-foreground">
                      {formatCnyShort(consoleMeta.balanceCny)}
                    </strong>
                    {consoleMeta.walletFrozen && (
                      <Badge variant="destructive" className="px-1 py-0 text-[10px]">
                        已冻结
                      </Badge>
                    )}
                  </span>

                  {consoleMeta.freeDailyTotal != null && (
                    <span className="inline-flex items-center gap-1">
                      <span>今日免费 DeepSeek</span>
                      <strong
                        className={`font-mono text-[12.5px] font-bold ${
                          consoleMeta.freeRemaining === 0
                            ? "text-amber-600 dark:text-amber-400"
                            : "text-emerald-700 dark:text-emerald-400"
                        }`}
                      >
                        {consoleMeta.freeRemaining != null ? consoleMeta.freeRemaining : "—"}/
                        {consoleMeta.freeDailyTotal} 次
                      </strong>
                    </span>
                  )}

                  <span className="hidden md:inline">
                    密钥 <strong className="font-mono text-foreground">{consoleMeta.keyCount}</strong> 把 · 累计{" "}
                    <strong className="font-mono text-foreground">
                      {consoleMeta.requestCount != null
                        ? consoleMeta.requestCount.toLocaleString()
                        : "—"}
                    </strong>{" "}
                    次调用
                  </span>
                </>
              ) : (
                <span>
                  点任意模型卡片即可查看配端与代码 · 登录后免充值领 Key 直接试跑免费模型
                </span>
              )}
            </>
          }
        />

        {!signedIn && activePartner && (
          <div
            role="status"
            className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200/80 bg-blue-50/70 px-3.5 py-2.5 text-xs text-slate-700 dark:border-blue-800/70 dark:bg-blue-950/35 dark:text-slate-200"
          >
            <span className="leading-relaxed">
              <strong className="text-blue-700 dark:text-blue-300">自营推广提示</strong>：当前通过「
              <strong>{activePartner.displayName}</strong>
              」专属链接访问。新客注册确认后，推广方将从您后续有效付费消耗中获得分成，不影响您的单价与公榜排序。
            </span>
            <span className="inline-flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="primary"
                size="xs"
                onClick={() => {
                  markPendingPartnerUserInitiated();
                  appStore.openAuthGate(
                    `通过「${activePartner.displayName}」自营推广链接注册，可在下方自由勾选或取消关联`,
                    "register",
                  );
                }}
              >
                新客注册体验
              </Button>
              <Button type="button" variant="ghost" size="xs" onClick={dismissPartnerAttribution}>
                无推荐继续
              </Button>
            </span>
          </div>
        )}

        {activeRoom === "models" && allModels.length > 0 && (
          <V3KpiStrip
            items={[
              {
                label: "全市场模型广场（1 把 Key 通用）",
                value:
                  recruitingModelsCount > 0
                    ? `${availableModelsCount} 款直连 · ${recruitingModelsCount} 款招商`
                    : `${availableModelsCount} 款 · ${activeFamilyCount} 大系列`,
                hint: "覆盖 10+ 主流厂商，价格与容量达标即开放，缺口型号公开招募一手源头",
              },
              {
                label: marketSummary
                  ? `对比全网 ${marketSummary.pricedStations.toLocaleString()} 家有价站中位数`
                  : "对比全网中位月估成本",
                value: maxMarketSavingsPct != null ? `最高省 ${maxMarketSavingsPct}%` : "实时同源比价",
                tone: "emerald",
                hint: "标准月工作量（3.6M 输入 + 0.9M 输出，50% 缓存）同口径实算，1:1 人民币永不过期",
              },
              {
                label: "网关实时可用率",
                value:
                  gatewayStatus?.successRate24hPct != null
                    ? `${gatewayStatus.successRate24hPct}%${
                        formatLatencyShort(gatewayStatus.avgTtftMs24h)
                          ? ` · P50 ${formatLatencyShort(gatewayStatus.avgTtftMs24h)}`
                          : ""
                      }`
                    : "主干在线",
                tone: gatewayStatus?.overall === "degraded" ? "amber" : "emerald",
                hint: "源自真实请求与主动流式巡检，上游报错或断流 100% 自动零扣费",
              },
              {
                label: "已入驻研发团队与企业专线",
                value: "114+ 支团队 · 674万+ 调用",
                tone: "blue",
                hint: "主干真实多子 Key 分权团队实绩 · 支持成员额度上限、对公打款与增值税发票",
              },
            ]}
          />
        )}

        <GatewayConsolePanel
          ref={consoleRef}
          catalog={catalog}
          baseUrl={baseUrl}
          anthropicBaseUrl={anthropicBaseUrl}
          brandName={brandName}
          activeView={activeRoom}
          onSelectView={handleSelectView}
          standaloneConsole
          modelCount={availableModelsCount}
          modelsContent={modelsContent}
          onCreatedKeyChange={setEphemeralKey}
          onWalletBalanceChange={setWalletBalanceCny}
          onMetaChange={setConsoleMeta}
          onConfigureKey={handleConfigureKey}
          onOpenEnterpriseInquiry={openEnterpriseInquiry}
        />

        {activeRoom === "models" && (
          <section
            aria-label="研发团队与企业入驻"
            className="border-t border-border bg-card px-4 py-4 sm:px-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/75 pb-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="info">
                  <Users className="h-3 w-3" />
                  <span>团队与企业入驻</span>
                </Badge>
                <h2 className="text-[14px] font-bold text-foreground">
                  已有 114+ 支研发团队与 AI 生产业务接入主干通道
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground tnum">
                <span>
                  主干累计调用 <strong className="font-mono text-foreground">674万+</strong>
                </span>
                <span>
                  多子 Key 分权团队 <strong className="font-mono text-foreground">114 支</strong>
                </span>
                <span>
                  独立合作保障专线 <strong className="font-mono text-foreground">6 条</strong>
                </span>
              </div>
            </div>

            <div className="mt-3.5 grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="border-l-2 border-primary/70 pl-3">
                <div className="text-[11px] font-semibold text-primary">
                  典型入驻 · 10~50 人研发团队
                </div>
                <div className="mt-0.5 text-[13px] font-bold text-foreground">
                  Claude Code / Codex 集中配端与子 Key 分权
                </div>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  主账号统一对公充值，按成员或项目签发独立限额子 Key 与模型白名单，月底一键导分账明细开票，免去员工各自贴票报销。
                </p>
              </div>

              <div className="border-l-2 border-emerald-500/75 pl-3">
                <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                  典型入驻 · AI SaaS / Agent 生产业务
                </div>
                <div className="mt-0.5 text-[13px] font-bold text-foreground">
                  多线路容灾切换与失败请求零扣费
                </div>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  主力模型配置多路同规格通道容灾切换（以实时可用通道为准），原生透传 Prompt 缓存压降长上下文成本，上游未返回或报错请求按网关规则零扣费。
                </p>
              </div>

              <div className="border-l-2 border-amber-500/75 pl-3">
                <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                  大客户对公 · 一手源头渠道招商
                </div>
                <div className="mt-0.5 text-[13px] font-bold text-foreground">
                  企业对公开票协商 &amp; 源头渠道直采
                </div>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  月耗 ¥1w+ 可提交企业入驻并按书面协议确认对公开票与专属通道；同时长期直采 Grok / Gemini Carbon / 豆包百炼等一手企业高并发源头（拒收二道混池）。
                </p>
              </div>
            </div>

            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2.5 border-t border-border/75 pt-3">
              <span className="text-xs text-muted-foreground">
                建议流程：先领免费额度或小额按量实测客户端兼容性 → 按成员拆分限额子 Key / 提交对公开票或源头供货合作
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="xs" onClick={openTeamKeyManager}>
                  <KeyRound className="h-3 w-3 text-muted-foreground" />
                  <span>创建团队限额子 Key</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => openSupplierRecruit()}
                  className="border-amber-300 text-amber-800 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-300 dark:hover:bg-amber-950/40"
                >
                  <Handshake className="h-3 w-3" />
                  <span>源头渠道供货入驻</span>
                </Button>
                <Button type="button" variant="primary" size="xs" onClick={openEnterpriseInquiry}>
                  <Building2 className="h-3 w-3" />
                  <span>企业入驻 / 申请对公开票</span>
                  <ArrowRight className="h-3 w-3" />
                </Button>
              </div>
            </div>
          </section>
        )}

        <V3WorkspaceFooter>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1 font-medium text-foreground">
              <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
              企业对公打款与增值税发票
            </span>
            <button
              type="button"
              onClick={openEnterpriseInquiry}
              className="font-medium text-primary hover:underline"
            >
              申请对公 / 开票 →
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Link href="/business" className="hover:text-foreground hover:underline">
              企业采购与比价单 →
            </Link>
            <Link href="/partner" className="hover:text-foreground hover:underline">
              合伙人计划 →
            </Link>
            <Link href="/governance" className="hover:text-foreground hover:underline">
              透明度说明
            </Link>
            <Link href="/" className="font-medium text-primary hover:underline">
              对比全网报价 →
            </Link>
          </div>
        </V3WorkspaceFooter>
      </V3WorkspaceFrame>

      {/* Right Slide-Over Model Detail & Quick-Connect Drawer (Radix Sheet via SideDrawer) */}
      {activeDrawerModel && (
        <ModelConnectDrawer
          model={activeDrawerModel}
          onClose={() => setDrawerModelId(null)}
          baseUrl={baseUrl}
          anthropicBaseUrl={anthropicBaseUrl}
          brandName={brandName}
          ephemeralKey={ephemeralKey}
          signedIn={signedIn}
          hasAnyKey={hasAnyKey}
          creatingKey={consoleMeta.creatingKey}
          walletFrozen={consoleMeta.walletFrozen}
          unit={unit}
          freeDailyCalls={freeCampaign?.dailyCalls ?? null}
          isFreeModel={Boolean(freeCampaign && freeCampaign.modelId === activeDrawerModel.id)}
          discount={computeOfficialDiscount(
            activeDrawerModel.inputCnyPerM,
            activeDrawerModel.officialInputCnyPerM,
            signedIn,
            walletBalanceCny,
          )}
          onQuickCreateKey={() => consoleRef.current?.quickCreateFirstKey()}
          onOpenFullClientModal={(client) => openModelConfig(activeDrawerModel, undefined, client)}
          onOpenKeyTester={() => openModelTester(activeDrawerModel)}
        />
      )}

      <ApiStatusPopover
        catalogEndpoints={catalog?.apiEndpoints}
        fallbackBaseUrl={baseUrl}
        fallbackRootUrl={anthropicBaseUrl}
      />
    </>
  );
}
