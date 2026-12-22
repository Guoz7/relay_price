import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { appStore, useAppStore, type VaultEntry } from "../lib/store";
import { normalizeRelayOrigin } from "../lib/clientConfigTemplates";
import {
  DRAWER_INK,
  DRAWER_MUTED,
  DRAWER_SCROLL_AREA,
  SideDrawer,
} from "./SideDrawer";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent } from "./ui/card";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";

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
    title: "流式首字 & 吞吐（自建行为抽测）",
    shortLabel: "TTFT 抽测",
    hint: "首字延迟与 tok/s",
    Icon: Gauge,
  },
  tool: {
    title: "Tool Calling 调用（自建行为抽测）",
    shortLabel: "Tool 抽测",
    hint: "检查是否触发 tool_calls",
    Icon: Wrench,
  },
  cache: {
    title: "Prompt Cache 缓存（自建行为抽测）",
    shortLabel: "缓存抽测",
    hint: "二次读取命中字段",
    Icon: Database,
  },
  iq: {
    title: "指令遵循行为抽测（自建行为抽测）",
    shortLabel: "行为抽测",
    hint: "算术 + 严格 JSON 抽测",
    Icon: Brain,
  },
};

type VerifyMode = "quick" | "deep";

function canWriteVault({ authToken, authUser, vaultOwner, authUnlocked }: ReturnType<typeof appStore.getSnapshot>) {
  return (!authToken && !vaultOwner) || Boolean(authToken && authUnlocked && authUser && vaultOwner === authUser.username);
}

interface RunSnapshot {
  runId: number;
  mode: VerifyMode;
  domain: string;
  baseUrl: string;
  apiKey: string;
  keyTail: string;
  group?: string;
  model: string;
  canonicalModel?: string;
  protocol: "openai" | "anthropic";
  checks: DeepVerifyCheckId[];
}

function maskKeyTail(raw: string): string {
  const k = raw.trim();
  if (!k) return "未填 Key";
  if (k.length <= 10) return `${k.slice(0, 3)}***${k.slice(-2)}`;
  return `${k.slice(0, 6)}...${k.slice(-4)}`;
}

function safeHostLabel(rawUrl: string, fallback: string): string {
  try {
    return new URL(rawUrl).hostname || fallback;
  } catch {
    return fallback;
  }
}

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

type FingerprintBadgeVariant = "success" | "warning" | "destructive" | "secondary";

interface FingerprintAssessment {
  status: FingerprintStatus;
  badge: string;
  headline: string;
  detail: string;
  variant: FingerprintBadgeVariant;
}

function normalizeModelToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[^/]+\//, "")
    .replace(/@.*$/, "")
    .replace(/[-_.]\d{8}$|[-_.]\d{4}$|[-_.]latest$/g, "")
    .replace(/[\s_.]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function extractModelFamily(raw: string): string | null {
  const norm = normalizeModelToken(raw);
  const prefixes = ["claude", "deepseek", "gpt", "o1", "o3", "o4", "gemini", "qwen", "glm", "kimi", "moonshot", "minimax", "grok", "doubao", "llama"];
  for (const p of prefixes) {
    if (norm.startsWith(p)) return p;
  }
  return norm.split("-")[0] || null;
}

function isNormalizedModelMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || b.startsWith(`${a}-`) || a.startsWith(`${b}-`);
}

function evaluateModelFingerprint(
  requested: string,
  returned: string | null | undefined,
  canonical?: string | null,
): FingerprintAssessment {
  const reqTrim = (requested || "").trim();
  const retTrim = (returned || "").trim();
  const canTrim = (canonical || "").trim();
  if (!retTrim) {
    return {
      status: "missing",
      badge: "响应体未报 model",
      headline: "服务端响应体未返回 model 字段（仅作响应体自报线索）",
      detail: "响应体自报线索缺失；无法仅凭返回体字段核对真实底层模型，请结合下方自建行为抽测结果综合判断。",
      variant: "secondary",
    };
  }
  const reqNorm = normalizeModelToken(reqTrim);
  const retNorm = normalizeModelToken(retTrim);
  const canNorm = canTrim ? normalizeModelToken(canTrim) : "";
  if (isNormalizedModelMatch(reqNorm, retNorm) || (canNorm && isNormalizedModelMatch(canNorm, retNorm))) {
    const aliasMatched = Boolean(canNorm && !isNormalizedModelMatch(reqNorm, retNorm) && isNormalizedModelMatch(canNorm, retNorm));
    return {
      status: "exact",
      badge: "✓ 自报指纹一致",
      headline: "响应体自报线索与目标模型一致",
      detail:
        reqTrim === retTrim
          ? `响应体自报线索：请求与返回均为 ${retTrim}（不单独证明后端真身）`
          : aliasMatched
            ? `响应体自报线索：别名 ${reqTrim} 对应规范名 ${canTrim}，与返回 ${retTrim} 等价（不单独证明后端真身）`
            : `响应体自报线索：去前缀/分隔符与日期后缀规范化一致（请求 ${reqTrim} → 返回 ${retTrim}）`,
      variant: "success",
    };
  }
  const reqFam = extractModelFamily(reqTrim);
  const canFam = canTrim ? extractModelFamily(canTrim) : null;
  const retFam = extractModelFamily(retTrim);
  if (retFam && ((reqFam && reqFam === retFam) || (canFam && canFam === retFam))) {
    return {
      status: "family",
      badge: "≈ 同系版本差异",
      headline: "响应体自报线索同属一族但子版本不同",
      detail: `响应体自报线索：请求 ${reqTrim}，实际返回 ${retTrim}（常见于上游路由到同系日期版或小版本，请结合自建行为抽测判断）`,
      variant: "warning",
    };
  }
  return {
    status: "mismatch",
    badge: "✕ 自报指纹不符",
    headline: `响应体自报线索不符：请求 ${reqTrim} 却返回 ${retTrim}`,
    detail: "响应体自报 model 与请求型号/规范名不属于同一模型族，存在中转混切其他模型的嫌疑。",
    variant: "destructive",
  };
}

export function KeyTesterDrawer() {
  const state = useAppStore();
  const { keyTester, vault, authToken, authUnlocked } = state;
  const vaultWritable = canWriteVault(state);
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
  const [usingResult, setUsingResult] = useState<"saved" | "failed" | null>(null);
  const [loading, setLoading] = useState(false);
  const [res, setRes] = useState<KeyVerifyResult | null>(null);
  const [deepRes, setDeepRes] = useState<DeepVerifyResponse | null>(null);
  const [receiptSnapshot, setReceiptSnapshot] = useState<RunSnapshot | null>(null);
  const [formExpanded, setFormExpanded] = useState(true);
  const activeRunIdRef = useRef(0);
  const resultRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!res && !deepRes) return;
    setFormExpanded(false);
    const t = setTimeout(() => {
      resultRef.current?.scrollIntoView({ behavior: "auto", block: "nearest" });
    }, 40);
    return () => clearTimeout(t);
  }, [res, deepRes]);

  useLayoutEffect(() => {
    activeRunIdRef.current += 1;
    setLoading(false);
    setTelemetrySent(false);
    setSavedConfirmed(false);
    setUsingResult(null);
    setRes(null);
    setDeepRes(null);
    setReceiptSnapshot(null);
    setFormExpanded(true);
    if (!keyTester) {
      setApiKey("");
      return;
    }
    const saved = vault.find((v) => v.domain === keyTester.domain);
    const cachedDetail = qc.getQueryData<SiteDetailResponse>(["site-detail", keyTester.domain.toLowerCase()]);
    const siteFirstModel = cachedDetail?.ok ? cachedDetail.flagshipQuotes[0]?.canonical : undefined;
    const rawGroup = (keyTester.group || "").trim();
    const normGroup = rawGroup.toLowerCase();
    const hasExplicitGroup = normGroup.length > 0;
    const isExplicitDefaultGroup = normGroup === "default";
    const matchedGroupKey =
      hasExplicitGroup && Array.isArray(saved?.keys)
        ? saved.keys.find((k) => {
            const kGroup = (k.groupName || "").trim().toLowerCase();
            if (!k.apiKey?.trim()) return false;
            // Strictly distinguish explicit "default" group from empty/unknown group keys.
            return kGroup === normGroup;
          })
        : !hasExplicitGroup && Array.isArray(saved?.keys)
          ? saved.keys.find((k) => !(k.groupName || "").trim() && k.apiKey?.trim())
          : undefined;
    const fallbackUnscopedKey =
      !hasExplicitGroup && !isExplicitDefaultGroup ? saved?.apiKey : undefined;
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
    const domainUnresolved =
      Boolean(keyTester.revealing) || keyTester.domain.startsWith("rp_") || keyTester.domain.includes("*");

    setBaseUrl(keyTester.baseUrl || saved?.baseUrl || (domainUnresolved ? "" : `https://${keyTester.domain}`));
    setApiKey(matchedGroupKey?.apiKey || fallbackUnscopedKey || "");
    setModel(targetModel);
    setProtocol(inferredProto);
    // Strictly default unchecked: never silently save keys or auto-share telemetry without explicit user opt-in
    setSaveToVault(false);
    setShareTelemetry(false);
    setSelectedChecks([...ALL_DEEP_CHECKS]);
    return () => { activeRunIdRef.current += 1; };
  }, [keyTester, qc, authToken]);

  if (!keyTester) return null;

  const isDomainMaskedToken =
    Boolean(keyTester.revealing) || keyTester.domain.startsWith("rp_") || keyTester.domain.includes("*");
  const hasManualBaseUrl =
    /^https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(baseUrl.trim()) &&
    !baseUrl.includes("rp_") &&
    !baseUrl.includes("*");
  const isTargetUnresolved = Boolean(keyTester.revealing) || (isDomainMaskedToken && !hasManualBaseUrl);
  const isBaseUrlEditedAway = (() => {
    if (!baseUrl.trim() || isTargetUnresolved) return false;
    try {
      const h = new URL(baseUrl.trim()).hostname.toLowerCase();
      return Boolean(h && keyTester.domain && !keyTester.domain.startsWith("rp_") && h !== keyTester.domain.toLowerCase());
    } catch {
      return false;
    }
  })();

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

  const upsertSavedKeySnapshot = (
    frozen: RunSnapshot,
    snap: NonNullable<VaultEntry["lastTest"]>,
    noteDetail: string,
  ) => {
    const current = appStore.getSnapshot();
    if (current.keyTester !== keyTester || frozen.runId !== activeRunIdRef.current || !canWriteVault(current)) return;
    const existing = current.vault.find((v) => v.domain === frozen.domain);
    const existingKeys = Array.isArray(existing?.keys) ? [...existing.keys] : [];
    const groupLabel = (frozen.group || "").trim();
    const matchIdx = existingKeys.findIndex((k) => k.apiKey.trim() === frozen.apiKey);
    if (matchIdx >= 0) {
      const prevK = existingKeys[matchIdx]!;
      existingKeys[matchIdx] = {
        ...prevK,
        model: frozen.model,
        protocol: frozen.protocol,
        groupName: groupLabel || prevK.groupName,
        lastTest: snap,
      };
    } else if (frozen.apiKey) {
      existingKeys.unshift({
        id: `${frozen.mode}-${Date.now()}`,
        label: groupLabel ? `${groupLabel} Key` : "已验真 Key",
        apiKey: frozen.apiKey,
        groupName: groupLabel,
        model: frozen.model,
        protocol: frozen.protocol,
        lastTest: snap,
        createdAt: snap.testedAt || new Date().toISOString(),
      });
    }
    appStore.upsertVault({
      domain: frozen.domain,
      name: keyTester.name,
      baseUrl: normalizeRelayOrigin(frozen.baseUrl),
      apiKey: frozen.apiKey,
      note: existing?.note || (groupLabel ? `关注分组: ${groupLabel}` : ""),
      model: frozen.model,
      protocol: frozen.protocol,
      ...(existingKeys.length > 0 ? { keys: existingKeys } : {}),
      lastTest: snap,
    });
    appStore.logMonitor({
      domain: frozen.domain,
      name: keyTester.name,
      kind: "key_test",
      ok: snap.ok,
      ms: snap.elapsedMs,
      detail: noteDetail,
    });
    setSavedConfirmed(true);
  };

  const persistWorkingKey = (out: KeyVerifyResult, frozen?: RunSnapshot) => {
    const target: RunSnapshot = frozen ?? {
      runId: activeRunIdRef.current,
      mode: "quick",
      domain: keyTester.domain,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      keyTail: maskKeyTail(apiKey),
      group: keyTester.group,
      model: model.trim() || "claude-sonnet-5-5",
      protocol,
      checks: [],
    };
    const snap = {
      ok: out.ok,
      elapsedMs: out.elapsedMs,
      httpStatus: out.httpStatus,
      model: target.model,
      returnedModel: out.returnedModel ?? null,
      error: out.error,
      testedAt: out.checkedAt || new Date().toISOString(),
    };
    upsertSavedKeySnapshot(target, snap, `${target.model} 快速连通 · 耗时 ${fmtSecZh(out.elapsedMs)}`);
  };

  const persistWorkingDeepKey = (out: DeepVerifyResponse, frozen?: RunSnapshot) => {
    const target: RunSnapshot = frozen ?? {
      runId: activeRunIdRef.current,
      mode: "deep",
      domain: keyTester.domain,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      keyTail: maskKeyTail(apiKey),
      group: keyTester.group,
      model: model.trim() || "claude-sonnet-5-5",
      protocol: out.protocol,
      checks: selectedChecks,
    };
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
      model: target.model,
      returnedModel,
      error: out.error,
      testedAt: out.checkedAt || new Date().toISOString(),
    };
    const ttftPart = out.checks.ttft?.ttftMs != null ? ` · TTFT ${out.checks.ttft.ttftMs}ms` : "";
    upsertSavedKeySnapshot(target, snap, `${target.model} 能力检查 ${out.summary.passed}/${out.summary.total} 通过${ttftPart}`);
  };

  const handleSelectModel = (nextModel: string) => {
    setModel(nextModel);
    if (!nextModel.toLowerCase().includes("claude") && protocol === "anthropic") {
      setProtocol("openai");
    }
  };

  const resolveTelemetryTarget = (frozenUrl: string, frozenDomain: string): string | null => {
    if (isBaseUrlEditedAway) return null;
    if (keyTester.siteToken && keyTester.siteToken.startsWith("rp_")) return keyTester.siteToken;
    if (frozenDomain && (frozenDomain.startsWith("rp_") || !frozenDomain.includes("*"))) {
      return frozenDomain;
    }
    try {
      const h = new URL(frozenUrl).hostname.toLowerCase();
      return h && !h.includes("*") ? h : null;
    } catch {
      return null;
    }
  };

  // Best-effort anonymous telemetry submission (strictly zero API keys / tokens / prompts)
  const submitAnonymousTelemetry = (payload: {
    domain: string;
    baseUrl: string;
    model: string;
    ok: boolean;
    httpStatus?: number;
    ttftMs?: number | null;
    toolOk?: boolean | null;
    cacheHit?: boolean | null;
  }) => {
    if (!authToken || !shareTelemetry) return;
    const targetDomain = resolveTelemetryTarget(payload.baseUrl, payload.domain);
    if (!targetDomain) return;
    const runId = activeRunIdRef.current;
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
        if (r?.ok && runId === activeRunIdRef.current) {
          setTelemetrySent(true);
          void qc.invalidateQueries({ queryKey: ["site-telemetry"] });
        }
      })
      .catch(() => {
        // Silently ignore telemetry failures; never disrupt key verification UX
      });
  };

  const runVerification = async (targetMode: VerifyMode) => {
    const cleanUrl = baseUrl.trim();
    const cleanKey = apiKey.trim();
    const cleanModel = model.trim();
    if (!cleanUrl || !cleanKey || !cleanModel) return;
    if (cleanUrl.startsWith("https://rp_") || cleanUrl.includes("*")) return;
    if (targetMode === "deep" && selectedChecks.length === 0) return;

    const runId = ++activeRunIdRef.current;
    const frozenDomain = isBaseUrlEditedAway ? safeHostLabel(cleanUrl, keyTester.domain) : keyTester.domain;
    const snapshot: RunSnapshot = {
      runId,
      mode: targetMode,
      domain: frozenDomain,
      baseUrl: cleanUrl,
      apiKey: cleanKey,
      keyTail: maskKeyTail(cleanKey),
      group: isBaseUrlEditedAway ? undefined : keyTester.group,
      model: cleanModel,
      canonicalModel:
        keyTester.model && keyTester.rawModel && cleanModel === keyTester.rawModel.trim()
          ? keyTester.model
          : undefined,
      protocol,
      checks: targetMode === "deep" ? [...selectedChecks] : [],
    };

    setLoading(true);
    setRes(null);
    setDeepRes(null);
    setReceiptSnapshot(snapshot);
    setSavedConfirmed(false);
    setUsingResult(null);
    setTelemetrySent(false);

    if (targetMode === "deep") {
      try {
        const out = await deepVerifyApiKey({
          baseUrl: snapshot.baseUrl,
          apiKey: snapshot.apiKey,
          model: snapshot.model,
          protocol: snapshot.protocol,
          checks: snapshot.checks,
        });
        if (runId !== activeRunIdRef.current) return;
        setDeepRes(out);
        const fpCheck = evaluateModelFingerprint(snapshot.model, pickReturnedModelFromDeep(out), snapshot.canonicalModel);
        const safePass = out.ok && fpCheck.status !== "mismatch" && out.summary.failed === 0;
        if (safePass && saveToVault) {
          persistWorkingDeepKey(out, snapshot);
        }
        const deepItems = ALL_DEEP_CHECKS.map((id) => out.checks[id]).filter(
          (item): item is DeepVerifyCheckItem => Boolean(item),
        );
        const deepStatus = deepItems.find((item) => typeof item.httpStatus === "number" && item.httpStatus > 0)?.httpStatus;
        submitAnonymousTelemetry({
          domain: snapshot.domain,
          baseUrl: snapshot.baseUrl,
          model: snapshot.model,
          ok: safePass,
          httpStatus: deepStatus,
          ttftMs: out.checks.ttft?.ttftMs ?? null,
          toolOk: out.checks.tool ? out.checks.tool.status === "pass" : null,
          cacheHit: out.checks.cache && out.checks.cache.cacheReadTokens != null ? out.checks.cache.cacheReadTokens > 0 : null,
        });
      } catch (err) {
        if (runId !== activeRunIdRef.current) return;
        setDeepRes({
          ok: false,
          checkedAt: new Date().toISOString(),
          model: snapshot.model,
          protocol: snapshot.protocol,
          summary: {
            passed: 0,
            warned: 0,
            failed: snapshot.checks.length,
            total: snapshot.checks.length,
            verdict: "failed",
          },
          checks: {},
          error: err instanceof Error ? err.message : "深度验真请求失败",
        });
      } finally {
        if (runId === activeRunIdRef.current) setLoading(false);
      }
      return;
    }

    try {
      const out = await verifyApiKey({
        baseUrl: snapshot.baseUrl,
        apiKey: snapshot.apiKey,
        model: snapshot.model,
        protocol: snapshot.protocol,
      });
      if (runId !== activeRunIdRef.current) return;
      setRes(out);
      const validReply = Boolean(out.ok && out.replyPreview && out.replyPreview.trim().length > 0 && out.replyPreview.trim() !== "(空回复)");
      const fpCheck = evaluateModelFingerprint(snapshot.model, out.returnedModel, snapshot.canonicalModel);
      if (validReply && fpCheck.status !== "mismatch" && saveToVault) {
        persistWorkingKey(out, snapshot);
      }
      submitAnonymousTelemetry({
        domain: snapshot.domain,
        baseUrl: snapshot.baseUrl,
        model: snapshot.model,
        ok: validReply,
        httpStatus: out.httpStatus > 0 ? out.httpStatus : undefined,
        ttftMs: null,
      });
    } catch (err) {
      if (runId !== activeRunIdRef.current) return;
      setRes({
        ok: false,
        httpStatus: 0,
        elapsedMs: 0,
        error: err instanceof Error ? err.message : "请求失败",
        checkedAt: new Date().toISOString(),
      });
    } finally {
      if (runId === activeRunIdRef.current) setLoading(false);
    }
  };

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    await runVerification(mode);
  };

  const deepReturnedModel = deepRes ? pickReturnedModelFromDeep(deepRes) : null;
  const hasReceipt = Boolean(res || deepRes);
  const isReceiptStale = Boolean(
    receiptSnapshot &&
      (baseUrl.trim() !== receiptSnapshot.baseUrl ||
        apiKey.trim() !== receiptSnapshot.apiKey ||
        model.trim() !== receiptSnapshot.model ||
        protocol !== receiptSnapshot.protocol),
  );
  const quickValidReply = Boolean(
    res?.ok && res.replyPreview && res.replyPreview.trim().length > 0 && res.replyPreview.trim() !== "(空回复)",
  );
  const quickFp = res ? evaluateModelFingerprint(receiptSnapshot?.model || model, res.returnedModel, receiptSnapshot?.canonicalModel) : null;
  const quickPassed = Boolean(quickValidReply && quickFp?.status !== "mismatch");
  const deepFp = deepRes ? evaluateModelFingerprint(receiptSnapshot?.model || deepRes.model, deepReturnedModel, receiptSnapshot?.canonicalModel) : null;
  const deepPassed = Boolean(
    deepRes && deepRes.ok && deepRes.summary.failed === 0 && deepFp?.status !== "mismatch",
  );
  const activeOk = mode === "deep" ? deepPassed : quickPassed;
  const formId = "key-tester-form";

  const openTestedConfig = () => {
    if (!receiptSnapshot || isReceiptStale || receiptSnapshot.runId !== activeRunIdRef.current) return;
    const cleanOrigin = normalizeRelayOrigin(receiptSnapshot.baseUrl);
    const testedModel = receiptSnapshot.model;
    const effectiveProtocol = deepRes?.protocol ?? receiptSnapshot.protocol;
    appStore.openConfigGenerator({
      name: keyTester.name,
      baseUrl: cleanOrigin,
      apiKey: receiptSnapshot.apiKey,
      model: testedModel,
      rawModel: testedModel,
      group: receiptSnapshot.group,
      protocol: effectiveProtocol,
    });
    appStore.closeKeyTester();
  };

  const markUsing = () => {
    const current = appStore.getSnapshot();
    if (!receiptSnapshot || isReceiptStale || receiptSnapshot.runId !== activeRunIdRef.current ||
        current.keyTester !== keyTester || !canWriteVault(current)) return;
    const cleanOrigin = normalizeRelayOrigin(receiptSnapshot.baseUrl);
    const domain = safeHostLabel(cleanOrigin, "").toLowerCase();
    if (!domain || domain.includes("*") || domain.startsWith("rp_")) {
      setUsingResult("failed");
      return;
    }
    const existing = current.vault.find((v) => v.domain === domain);
    // Marking the station is not consent to store the tested Key. Preserve any saved keys and their endpoint.
    appStore.upsertVault({
      domain,
      name: existing?.name || (isBaseUrlEditedAway ? domain : keyTester.name),
      baseUrl: existing?.baseUrl || cleanOrigin,
      apiKey: "", // upsertVault preserves existing keys when keys is omitted.
      note: existing?.note ?? (receiptSnapshot.group ? `关注分组: ${receiptSnapshot.group}` : ""),
      model: existing?.model || receiptSnapshot.model,
      protocol: existing?.protocol || deepRes?.protocol || receiptSnapshot.protocol,
      status: "using",
    });
    const updated = appStore.getSnapshot().vault.find((v) => v.domain === domain);
    setUsingResult(updated?.status === "using" ? "saved" : "failed");
  };

  const relayBar = receiptSnapshot && !isReceiptStale && (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-emerald-50/35 px-3.5 py-2.5 dark:border-slate-800 dark:bg-emerald-950/20">
      <button type="button" onClick={openTestedConfig} className="font-semibold text-emerald-700 hover:underline dark:text-emerald-300">
        带此 Key 一键配客户端 →
      </button>
      <button
        type="button"
        disabled={!vaultWritable || usingResult === "saved"}
        onClick={markUsing}
        className="text-[11.5px] font-medium text-slate-600 enabled:hover:underline dark:text-slate-300"
        aria-live="polite"
      >
        {usingResult === "saved" ? "✓ 已设为在用" : "设为我的主力站"}
      </button>
      {!vaultWritable && <span className={DRAWER_MUTED}>请先解锁密码本</span>}
      {usingResult === "failed" && <span role="alert" className="text-amber-700 dark:text-amber-300">未能保存，请检查站点地址。</span>}
    </div>
  );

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
      const hit = item.cacheReadTokens != null ? `${item.cacheReadTokens.toLocaleString()} tok` : "未返回字段";
      const total = item.promptTokens != null ? ` / ${item.promptTokens.toLocaleString()}` : "";
      return `${hit}${total}`;
    }
    return item.status === "pass" ? "算术+JSON 精确通过" : item.status === "warn" ? "格式偏差" : "未通过";
  };

  return (
    <SideDrawer
      title={`现场测 Key · ${keyTester.name}`}
      close={() => appStore.closeKeyTester()}
      maxWidthClass="max-w-[540px]"
      subtitle={
        <div className="flex flex-wrap items-center gap-2">
          {keyTester.group && !isBaseUrlEditedAway && <Badge variant="info">当前分组 · {keyTester.group}</Badge>}
          {isBaseUrlEditedAway && <Badge variant="warning">已切换自定义地址（脱离原站分组）</Badge>}
          <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
            <Lock className="size-3 text-emerald-600 dark:text-emerald-400" />
            经无日志代理发起；仅勾选保存后写入本机或加密库
          </span>
        </div>
      }
      tabs={
        <div className="border-b border-slate-200/80 px-5 pb-3 dark:border-slate-800">
          <Tabs value={mode} onValueChange={(v) => setMode(v as VerifyMode)}>
            <TabsList>
              <TabsTrigger value="deep">
                <ShieldCheck className="size-3.5" />
                自建行为抽测（首字 / Tool / 缓存 / 指令）
              </TabsTrigger>
              <TabsTrigger value="quick">
                <Zap className="size-3.5" />
                快速连通
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      }
      footer={
        <>
          <div className="flex flex-wrap items-center gap-2">
            {activeOk && !savedConfirmed && receiptSnapshot && !isReceiptStale && vaultWritable && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  if (mode === "deep" && deepRes) persistWorkingDeepKey(deepRes, receiptSnapshot);
                  else if (res) persistWorkingKey(res, receiptSnapshot);
                }}
              >
                <BookmarkPlus className="size-3.5" />
                {authToken && authUnlocked ? "存加密密码本" : "暂存本机"}
              </Button>
            )}
            {activeOk && savedConfirmed && (
              <Badge variant="success">
                ✓ 已{authToken && authUnlocked ? "存入密码本" : "暂存本机"}
              </Badge>
            )}
            {hasReceipt && activeOk && !isReceiptStale && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={loading || isTargetUnresolved}
                onClick={() => void runVerification(mode)}
              >
                {loading ? <Loader2 className="size-3.5 animate-spin" /> : "再测一次"}
              </Button>
            )}
            {!hasReceipt && (
              <span className={`text-[11px] ${DRAWER_MUTED}`}>
                {mode === "deep" ? `已选 ${selectedChecks.length}/4 项（最多 5 次上游请求）` : "仅发送 1 次非流式连通探测"}
              </span>
            )}
          </div>
          {activeOk && !isReceiptStale && receiptSnapshot ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={openTestedConfig}
            >
              <Wrench className="size-3.5" />
              用实测配置客户端 →
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={loading || isTargetUnresolved || !baseUrl.trim() || !apiKey.trim() || !model.trim() || (mode === "deep" && selectedChecks.length === 0)}
              onClick={() => void runVerification(mode)}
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
                  ? `抽测中 (${selectedChecks.length}项)…`
                  : "测速中…"
                : isReceiptStale
                  ? "重新抽测当前配置"
                  : mode === "deep"
                    ? `启动自建行为抽测（${selectedChecks.length} 项）`
                    : "立即检测连通"}
            </Button>
          )}
        </>
      }
    >
      <div className={`${DRAWER_SCROLL_AREA} space-y-3 text-xs`}>
        {isTargetUnresolved && (
          <Card className="border-amber-200 bg-amber-50/60 p-3 dark:border-amber-900 dark:bg-amber-950/35">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-amber-800 dark:text-amber-200">
                {keyTester.revealing ? "正在解锁站点真实地址…" : keyTester.revealError || "尚未解锁该站真实域名，请先登录或手动填写目标地址。"}
              </span>
            </div>
          </Card>
        )}

        {hasReceipt && !formExpanded ? (
          <Card className="px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11.5px] font-semibold text-slate-900 dark:text-slate-100">
                  <span className="truncate">{safeHostLabel(baseUrl, keyTester.name)}</span>
                  <span className="text-slate-300 dark:text-slate-600">·</span>
                  <span className="truncate text-blue-700 dark:text-blue-300">{model.trim()}</span>
                  <span className="text-slate-300 dark:text-slate-600">·</span>
                  <span className="text-slate-500">{protocol.toUpperCase()}</span>
                </div>
                <div className={`mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] ${DRAWER_MUTED}`}>
                  <span>Key {maskKeyTail(apiKey)}</span>
                  {keyTester.group && !isBaseUrlEditedAway && <span>· 分组 {keyTester.group}</span>}
                </div>
              </div>
              <Button type="button" variant="outline" size="xs" onClick={() => setFormExpanded(true)}>
                修改参数
              </Button>
            </div>
          </Card>
        ) : (
          <Card>
            <CardContent className="p-3.5 pt-3.5">
              <form id={formId} onSubmit={handleRun} className="space-y-3">
                {hasReceipt && (
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
                    <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">修改测试参数</span>
                    <Button type="button" variant="ghost" size="xs" onClick={() => setFormExpanded(false)}>
                      收起参数
                    </Button>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label htmlFor="kt-baseurl" className={`block text-[11px] ${DRAWER_MUTED}`}>接口地址 (Base URL)</label>
                    <Input
                      id="kt-baseurl"
                      type="url"
                      required
                      placeholder="https://example.com"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      className="mt-1 font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="kt-apikey" className={`block text-[11px] ${DRAWER_MUTED}`}>API Key</label>
                    <Input
                      id="kt-apikey"
                      type="password"
                      required
                      placeholder="sk-..."
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      className="mt-1 font-mono"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-[11px] ${DRAWER_MUTED}`}>测试模型</span>
                    <span className="text-[10.5px] text-slate-400">点选或手填精确调用名</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {MODEL_PRESETS.map((preset) => {
                      const active = model.trim() === preset.id;
                      return (
                        <Button
                          key={preset.id}
                          type="button"
                          variant={active ? "primary" : "secondary"}
                          size="xs"
                          onClick={() => handleSelectModel(preset.id)}
                          className="h-6.5 px-2 font-mono text-[11px]"
                        >
                          {preset.id}
                        </Button>
                      );
                    })}
                    {siteSuggestedModels.slice(0, 2).map((slug) => {
                      const active = model.trim() === slug;
                      return (
                        <Button
                          key={slug}
                          type="button"
                          variant={active ? "primary" : "outline"}
                          size="xs"
                          onClick={() => handleSelectModel(slug)}
                          className="h-6.5 px-2 font-mono text-[11px]"
                          title="该站已收录的主力模型"
                        >
                          {slug}
                        </Button>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-2">
                    <div>
                      <label htmlFor="kt-model" className={`block text-[11px] ${DRAWER_MUTED}`}>实际请求模型 ID</label>
                      <Input
                        id="kt-model"
                        type="text"
                        required
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                        placeholder="输入任意模型名..."
                        className="mt-1 font-mono"
                      />
                    </div>
                    <div>
                      <label htmlFor="kt-protocol" className={`block text-[11px] ${DRAWER_MUTED}`}>协议格式</label>
                      <div className="mt-1">
                        <Select value={protocol} onValueChange={(v) => setProtocol(v as "openai" | "anthropic")}>
                          <SelectTrigger id="kt-protocol" aria-label="协议格式">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="openai">OpenAI 兼容（通用）</SelectItem>
                            <SelectItem value="anthropic">Anthropic 原生（仅 Claude）</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  </div>
                </div>

                {mode === "deep" && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 dark:border-slate-800">
                    <span className={`text-[11px] ${DRAWER_MUTED}`}>检验项目 ({selectedChecks.length}/4)</span>
                    <div className="flex flex-wrap gap-2">
                      {ALL_DEEP_CHECKS.map((id) => {
                        const meta = DEEP_CHECK_META[id];
                        const checked = selectedChecks.includes(id);
                        return (
                          <label
                            key={id}
                            className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300"
                          >
                            <Checkbox checked={checked} onCheckedChange={() => toggleCheck(id)} />
                            <span className={checked ? "font-medium text-slate-900 dark:text-slate-100" : DRAWER_MUTED}>
                              {meta.shortLabel}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-slate-100 pt-2.5 text-[11px] dark:border-slate-800">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700 dark:text-slate-300">
                    <Checkbox disabled={!vaultWritable} checked={vaultWritable && saveToVault} onCheckedChange={(c) => setSaveToVault(Boolean(c))} />
                    <span>{!vaultWritable ? "请先解锁密码本再保存" : authToken && authUnlocked ? "测通后加密同步密码本" : "测通后仅暂存本机浏览器"}</span>
                  </label>
                  {authToken && !isBaseUrlEditedAway && (
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-600 dark:text-slate-400">
                      <Checkbox checked={shareTelemetry} onCheckedChange={(c) => setShareTelemetry(Boolean(c))} />
                      <span>
                        测完后主动贡献脱敏耗时（默认关闭，不含 Key）{telemetrySent && <strong className="ml-1 text-emerald-600 dark:text-emerald-400">✓</strong>}
                      </span>
                    </label>
                  )}
                </div>
              </form>
            </CardContent>
          </Card>
        )}

        <div ref={resultRef} className="scroll-mt-2" />

        {hasReceipt && isReceiptStale && receiptSnapshot && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/75 px-3 py-2 text-[11.5px] text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <span>
              参数已改（下方回执属于 <strong className="font-mono">{receiptSnapshot.model}</strong> · {receiptSnapshot.keyTail}），需重测当前配置。
            </span>
          </div>
        )}

        {/* Quick check result */}
        {res && (() => {
          const fp = quickFp ?? evaluateModelFingerprint(receiptSnapshot?.model || model, res.returnedModel, receiptSnapshot?.canonicalModel);
          const isMismatch = fp.status === "mismatch";
          const isEmpty200 = Boolean(res.ok && !quickValidReply);
          return (
            <Card className={`overflow-hidden ${isReceiptStale ? "opacity-75" : ""}`}>
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-blue-50/50 px-3.5 py-1.5 text-[10.5px] text-blue-700 dark:border-slate-800 dark:bg-blue-950/30 dark:text-blue-300">
                <span className="font-medium">本机私有测试结果，不混入公开验证报告</span>
                <span className="text-[10px] opacity-80">响应体自报线索</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                <span
                  className={`inline-flex items-center gap-1.5 font-semibold ${
                    isMismatch
                      ? "text-rose-700 dark:text-rose-300"
                      : quickValidReply
                        ? "text-emerald-700 dark:text-emerald-300"
                        : isEmpty200
                          ? "text-amber-700 dark:text-amber-300"
                          : "text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {isMismatch ? (
                    <XCircle className="size-4 shrink-0" />
                  ) : quickValidReply ? (
                    <CheckCircle2 className="size-4 shrink-0" />
                  ) : isEmpty200 ? (
                    <AlertTriangle className="size-4 shrink-0" />
                  ) : (
                    <XCircle className="size-4 shrink-0" />
                  )}
                  {isMismatch
                    ? "指纹不一致 · 疑似偷换模型"
                    : quickValidReply
                      ? `非流式接口连通 (响应耗时 ${fmtSecZh(res.elapsedMs)}) · 未验防降智`
                      : isEmpty200
                        ? `HTTP ${res.httpStatus || 200} 空回复（不可用于生产）`
                        : `连接失败 (HTTP ${res.httpStatus || "超时"})`}
                </span>
                <Badge variant={fp.variant}>{fp.badge}</Badge>
              </div>

              <dl className="grid grid-cols-2 gap-3 border-t border-slate-100 bg-slate-50/70 px-3.5 py-2 font-mono text-[11px] dark:border-slate-800 dark:bg-slate-950/50">
                <div className="min-w-0">
                  <dt className={`font-sans text-[10.5px] ${DRAWER_MUTED}`}>本次请求模型</dt>
                  <dd className={`mt-0.5 truncate font-semibold ${DRAWER_INK}`}>{receiptSnapshot?.model || model.trim()}</dd>
                </div>
                <div className="min-w-0">
                  <dt className={`font-sans text-[10.5px] ${DRAWER_MUTED}`}>响应体自报 model</dt>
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
                <div className="rounded-md bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 break-all dark:bg-slate-950 dark:text-slate-300">
                  {res.error || res.replyPreview || "服务端返回空内容，请检查模型调用名或更换自建行为抽测核实。"}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={loading}
                  onClick={() => {
                    setMode("deep");
                    void runVerification("deep");
                  }}
                >
                  <ShieldCheck className="size-3" /> 改跑「自建行为抽测」核查 Tool / 缓存 / 指令 →
                </Button>
              </div>
              {quickValidReply && !isMismatch && relayBar}
            </Card>
          );
        })()}

        {/* Deep check results */}
        {deepRes && (() => {
          const testedModel = receiptSnapshot?.model || deepRes.model;
          const fp = deepFp ?? evaluateModelFingerprint(testedModel, deepReturnedModel, receiptSnapshot?.canonicalModel);
          const iqCheck = deepRes.checks.iq;
          const isDanger = fp.status === "mismatch" || iqCheck?.status === "fail" || deepRes.summary.verdict === "failed";
          const isGood = !isDanger && deepRes.summary.verdict === "excellent";
          const truthHeading =
            fp.status === "mismatch"
              ? `自报模型与请求不符（${deepRes.summary.passed}/${deepRes.summary.total}）`
              : iqCheck?.status === "fail"
                ? `自建行为抽测未通过（${deepRes.summary.passed}/${deepRes.summary.total}）`
                : deepRes.summary.verdict === "excellent"
                  ? `自建行为抽测全部通过（${deepRes.summary.passed}/${deepRes.summary.total}）`
                  : deepRes.summary.verdict === "partial"
                    ? `自建行为抽测部分通过（${deepRes.summary.passed}过 / ${deepRes.summary.warned}警 / ${deepRes.summary.failed}败）`
                    : `自建行为抽测未通过（${deepRes.summary.failed}/${deepRes.summary.total} 失败）`;
          return (
            <Card className={`overflow-hidden ${isReceiptStale ? "opacity-75" : ""}`}>
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-blue-50/50 px-3.5 py-1.5 text-[10.5px] text-blue-700 dark:border-slate-800 dark:bg-blue-950/30 dark:text-blue-300">
                <span className="font-medium">本机私有测试结果，不混入公开验证报告</span>
                <span className="text-[10px] opacity-80">自建行为抽测</span>
              </div>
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
                  <Badge variant="secondary" className="font-mono uppercase">{deepRes.protocol}</Badge>
                  <Badge variant={fp.variant}>{fp.badge}</Badge>
                </div>
              </div>

              <dl className="grid grid-cols-2 gap-3 border-t border-slate-100 bg-slate-50/70 px-3.5 py-2 font-mono text-[11px] dark:border-slate-800 dark:bg-slate-950/50">
                <div className="min-w-0">
                  <dt className={`font-sans text-[10.5px] ${DRAWER_MUTED}`}>本次请求模型</dt>
                  <dd className={`mt-0.5 truncate font-semibold ${DRAWER_INK}`}>{testedModel}</dd>
                </div>
                <div className="min-w-0">
                  <dt className={`font-sans text-[10.5px] ${DRAWER_MUTED}`}>响应体自报 model</dt>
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
              <div className="border-t border-slate-100 px-3.5 py-1.5 text-[10.5px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                {fp.detail}
              </div>

              {deepRes.error && (
                <div className="border-t border-slate-100 bg-rose-50/50 px-3.5 py-2 font-mono text-[11px] text-rose-700 break-all dark:border-slate-800 dark:bg-rose-950/30 dark:text-rose-300">
                  {deepRes.error}
                </div>
              )}

              {Object.keys(deepRes.checks).length > 0 && (
                <Table className="border-t border-slate-100 tnum dark:border-slate-800">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="pl-3.5">检验项</TableHead>
                      <TableHead>实测指标与详情</TableHead>
                      <TableHead className="pr-3.5 text-right">结果</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ALL_DEEP_CHECKS.map((id) => {
                      const item = deepRes.checks[id];
                      if (!item) return null;
                      const meta = DEEP_CHECK_META[id];
                      const st = getStatusStyles(item.status);
                      const StatusIcon = st.Icon;
                      const badgeVariant =
                        item.status === "pass" ? "success" : item.status === "warn" ? "warning" : item.status === "fail" ? "destructive" : "secondary";
                      const rowDiffModel = item.returnedModel && deepReturnedModel && item.returnedModel !== deepReturnedModel;
                      return (
                        <TableRow key={id} className="align-top">
                          <TableCell className="pl-3.5 whitespace-nowrap">
                            <div className={`font-medium ${DRAWER_INK}`}>{meta.shortLabel}</div>
                            <div className="font-mono text-[10px] text-slate-400">{fmtSecZh(item.elapsedMs)}</div>
                          </TableCell>
                          <TableCell>
                            <div className="font-mono text-[11px] font-medium text-slate-800 dark:text-slate-100">
                              {formatMetricSummary(id, item)}
                            </div>
                            <div className={`mt-0.5 text-[10.5px] leading-snug ${DRAWER_MUTED}`}>
                              {item.detail}
                              {rowDiffModel && (
                                <span className="ml-1.5 inline-block rounded bg-amber-50 px-1 font-mono text-[10px] text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                                  返回: {item.returnedModel}
                                </span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="pr-3.5 text-right whitespace-nowrap">
                            <Badge variant={badgeVariant}>
                              <StatusIcon className="size-3" />
                              {st.label}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
              {!isDanger && relayBar}
            </Card>
          );
        })()}
      </div>
    </SideDrawer>
  );
}
