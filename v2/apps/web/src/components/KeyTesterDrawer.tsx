import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  Copy,
  ExternalLink,
  Info,
  Loader2,
  Lock,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import {
  EDGE_L3_CONTEXT_BOUNDS,
  VERIFY_TIER_SPECS,
  fmtSecZh,
  formatRelativeTime,
  type SiteDetailResponse,
} from "@relay/shared";
import {
  type ExecutableVerifyTierId,
  fetchVerifyCommons,
  fetchVerifyReport,
  type KeyVerifyResult,
  publishVerifyToCommons,
  reportSiteTelemetry,
  verifyApiKey,
  type VerifyCheckReceiptV2,
  type VerifyProtocol,
  type VerifyReportV2,
  verifySuiteApiKey,
  type VerifySuiteResponse,
} from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import {
  CHECK_DISPLAY_META,
  CHECK_STATUS_META,
  extractStationDomain,
  formatAuthoritativeLevel,
  formatFxDeviationPct,
  saveLocalVerifyReport,
  VERDICT_META,
} from "../lib/verifyReports";

const MODEL_PRESETS = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "gpt-5.4", label: "GPT-5.4" },
  { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1" },
  { id: "gpt-4o-mini", label: "GPT-4o mini" },
] as const;

const EXECUTABLE_TIERS: Array<{
  id: ExecutableVerifyTierId;
  shortTitle: string;
  subLabel: string;
}> = [
  { id: "l0", shortTitle: "L0 路由对齐", subLabel: "1–3s · 目录" },
  { id: "l1", shortTitle: "L1 延迟与签名", subLabel: "4–12s · 负测" },
  { id: "l2", shortTitle: "L2 开源 8 项防降智", subLabel: "10–25s · 推荐" },
  { id: "l3", shortTitle: "L3 RULER长文多跳", subLabel: "15–28s · 4k–16k" },
];

const L3_CONTEXT_OPTIONS = [4000, 8000, 12000, 16000] as const;

type VerifyMode = "suite" | "quick";

function resolveQuickProtocol(proto: VerifyProtocol, modelName: string): "openai" | "anthropic" {
  if (proto === "anthropic") return "anthropic";
  if (proto === "auto" && modelName.toLowerCase().includes("claude")) return "anthropic";
  return "openai";
}

function renderCheckSpecificMetrics(check: VerifyCheckReceiptV2, report: VerifyReportV2) {
  const rows: Array<{ label: string; value: string; tone?: "ok" | "bad" | "neutral" }> = [];

  if (check.id === "routing") {
    rows.push({ label: "请求模型", value: report.model });
    rows.push({ label: "实际返回", value: check.returnedModel || "未回传" });
  } else if (check.id === "fingerprint") {
    rows.push({ label: "TTFT 首字", value: check.ttftMs != null ? `${check.ttftMs} ms` : "—" });
    rows.push({ label: "估算吞吐", value: check.tps != null ? `${check.tps} tok/s` : "—" });
  } else if (check.id === "thinking") {
    if (check.negativeCheckPassed === true) {
      rows.push({ label: "篡改负测", value: "✓ 篡改负测通过（拒收伪造）", tone: "ok" });
    } else if (check.negativeCheckPassed === false) {
      rows.push({ label: "篡改负测", value: "✕ 篡改负测失效", tone: "bad" });
    } else {
      rows.push({ label: "Thinking 签名", value: check.status === "skipped" ? "非思考模型跳过" : "已核查" });
    }
    rows.push({ label: "耗时", value: fmtSecZh(check.elapsedMs) || `${check.elapsedMs}ms` });
  } else if (check.id === "cache") {
    rows.push({
      label: "缓存读取",
      value: check.cacheReadTokens != null ? `${check.cacheReadTokens.toLocaleString()} tok` : "无字段",
    });
    rows.push({
      label: "缓存写入 / 输入",
      value:
        check.cacheCreationTokens != null
          ? `${check.cacheCreationTokens.toLocaleString()} tok`
          : check.promptTokens != null
            ? `${check.promptTokens.toLocaleString()} tok`
            : "—",
    });
  } else if (check.id === "context_hop") {
    rows.push({
      label: "上下文长度",
      value: check.promptTokens != null ? `${check.promptTokens.toLocaleString()} tok` : "—",
    });
    rows.push({ label: "TTFT", value: check.ttftMs != null ? `${check.ttftMs} ms` : "—" });
  } else if (check.id === "billing_audit") {
    const ba = report.billingAudit;
    rows.push({
      label: "实扣汇率 / 宣称",
      value: `${ba.actualFxCny != null ? `¥${ba.actualFxCny.toFixed(2)}` : "未探测"} / ${
        ba.declaredFxCny != null ? `¥${ba.declaredFxCny.toFixed(2)}` : "—"
      }`,
    });
    rows.push({
      label: "偏差",
      value: formatFxDeviationPct(ba.billingDeviationPct),
      tone:
        ba.billingDeviationPct != null && Math.abs(ba.billingDeviationPct) > 10
          ? "bad"
          : ba.billingDeviationPct != null
            ? "ok"
            : "neutral",
    });
  } else {
    rows.push({ label: "返回模型", value: check.returnedModel || "—" });
    rows.push({ label: "耗时", value: fmtSecZh(check.elapsedMs) || `${check.elapsedMs}ms` });
  }

  return rows;
}

export function KeyTesterDrawer() {
  const { keyTester, vault, authToken } = useAppStore();
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = useState<VerifyMode>("suite");
  const [tier, setTier] = useState<ExecutableVerifyTierId>("l2");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("claude-sonnet-5-5");
  const [protocol, setProtocol] = useState<VerifyProtocol>("auto");

  // Advanced suite params
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [canonicalGroup, setCanonicalGroup] = useState("default");
  const [contextTokens, setContextTokens] = useState<number>(EDGE_L3_CONTEXT_BOUNDS.def);
  const [declaredFxCny, setDeclaredFxCny] = useState("");
  const [balanceProbeUrl, setBalanceProbeUrl] = useState("");
  const [sessionCredential, setSessionCredential] = useState("");
  const [publishToCommons, setPublishToCommons] = useState(false);

  // Commons reuse banner interaction
  const [commonsDetailOpen, setCommonsDetailOpen] = useState(false);
  const [forceOwnKey, setForceOwnKey] = useState(false);

  // Vault & telemetry options
  const [saveToVault, setSaveToVault] = useState(false);
  const [shareTelemetry, setShareTelemetry] = useState(false);
  const [telemetrySent, setTelemetrySent] = useState(false);
  const [savedConfirmed, setSavedConfirmed] = useState(false);

  // Results & submission state
  const [loading, setLoading] = useState(false);
  const [res, setRes] = useState<KeyVerifyResult | null>(null);
  const [suiteRes, setSuiteRes] = useState<VerifySuiteResponse | null>(null);
  const [suiteErr, setSuiteErr] = useState<string | null>(null);

  // Suite report actions
  const [copiedJson, setCopiedJson] = useState(false);
  const [publishingPool, setPublishingPool] = useState(false);
  const [manualPublished, setManualPublished] = useState(false);
  const [publishErr, setPublishErr] = useState<string | null>(null);

  // Debounced domain & model for automatic 24h reuse-pool check
  const resolvedStationDomain = useMemo(
    () => extractStationDomain(baseUrl, keyTester?.domain),
    [baseUrl, keyTester?.domain],
  );
  const [debouncedProbe, setDebouncedProbe] = useState<{ domain: string; model: string; group: string }>({
    domain: "",
    model: "",
    group: "default",
  });

  useEffect(() => {
    if (!keyTester) return;
    const saved = vault.find((v) => v.domain === keyTester.domain);
    const cachedDetail = qc.getQueryData<SiteDetailResponse>(["site-detail", keyTester.domain.toLowerCase()]);
    const siteFirstModel = cachedDetail?.ok ? cachedDetail.flagshipQuotes[0]?.canonical : undefined;

    setBaseUrl(keyTester.baseUrl || saved?.baseUrl || `https://${keyTester.domain}`);
    setApiKey(saved?.apiKey || "");
    setModel(saved?.model || siteFirstModel || "claude-sonnet-5-5");
    setProtocol(saved?.protocol || "auto");
    // Strictly default unchecked: never silently save keys without explicit user opt-in
    setSaveToVault(false);
    setShareTelemetry(Boolean(authToken));
    setTelemetrySent(false);
    setSavedConfirmed(false);
    setCommonsDetailOpen(false);
    setForceOwnKey(false);
    setRes(null);
    setSuiteRes(null);
    setSuiteErr(null);
    setManualPublished(false);
    setPublishErr(null);
    setCopiedJson(false);
  }, [keyTester, qc, authToken]);

  // Escape key dismissal
  useEffect(() => {
    if (!keyTester) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        appStore.closeKeyTester();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keyTester]);

  // Debounce (stationDomain, model) for reuse-pool lookup
  useEffect(() => {
    if (!keyTester || mode !== "suite") {
      setDebouncedProbe({ domain: "", model: "", group: "default" });
      return;
    }
    const cleanModel = model.trim();
    const cleanGroup = canonicalGroup.trim() || "default";
    const timer = setTimeout(() => {
      setDebouncedProbe({
        domain: resolvedStationDomain,
        model: cleanModel,
        group: cleanGroup,
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [keyTester, mode, resolvedStationDomain, model, canonicalGroup]);

  const commonsQ = useQuery({
    queryKey: ["verify-commons-hit", debouncedProbe.domain, debouncedProbe.model, debouncedProbe.group],
    queryFn: () =>
      fetchVerifyCommons({
        stationDomain: debouncedProbe.domain,
        model: debouncedProbe.model,
        canonicalGroup: debouncedProbe.group,
        limit: 5,
      }),
    enabled: Boolean(
      keyTester &&
        mode === "suite" &&
        debouncedProbe.domain &&
        debouncedProbe.model &&
        !debouncedProbe.domain.includes("*") &&
        !debouncedProbe.domain.startsWith("rp_"),
    ),
    staleTime: 30_000,
    retry: false,
  });

  const freshHit = commonsQ.data?.freshHit ?? null;
  const freshHitDetailQ = useQuery({
    queryKey: ["verify-report-detail", freshHit?.reportId],
    queryFn: () => fetchVerifyReport(freshHit!.reportId),
    enabled: Boolean(keyTester && mode === "suite" && commonsDetailOpen && freshHit?.reportId),
    staleTime: 60_000,
    retry: false,
  });

  if (!keyTester) return null;
  const cachedDetail = qc.getQueryData<SiteDetailResponse>(["site-detail", keyTester.domain.toLowerCase()]);
  const siteSuggestedModels = (cachedDetail?.ok ? cachedDetail.flagshipQuotes.map((q) => q.canonical) : []).filter(
    (slug) => slug && !MODEL_PRESETS.some((p) => p.id === slug),
  );
  const selectedTierSpec = VERIFY_TIER_SPECS.find((t) => t.id === tier) ?? VERIFY_TIER_SPECS[2]!;
  const l4Spec = VERIFY_TIER_SPECS.find((t) => t.id === "l4");

  const hasCustomAdvanced =
    canonicalGroup.trim() !== "default" ||
    contextTokens !== EDGE_L3_CONTEXT_BOUNDS.def ||
    declaredFxCny.trim() !== "" ||
    balanceProbeUrl.trim() !== "" ||
    sessionCredential.trim() !== "" ||
    publishToCommons;

  const persistWorkingKey = (out: KeyVerifyResult) => {
    const cleanModel = model.trim() || "claude-sonnet-5-5";
    const quickProto = resolveQuickProtocol(protocol, cleanModel);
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
    appStore.upsertVault({
      domain: keyTester.domain,
      name: keyTester.name,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      note: existing?.note || "",
      model: cleanModel,
      protocol: quickProto,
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

  const persistWorkingSuiteKey = (out: VerifySuiteResponse) => {
    const report = out.report;
    const cleanModel = report.model || model.trim() || "claude-sonnet-5-5";
    const primaryMs =
      report.ttftP50Ms ??
      report.checks.find((c) => c.ttftMs != null && c.ttftMs > 0)?.ttftMs ??
      report.checks.find((c) => c.elapsedMs > 0)?.elapsedMs ??
      0;
    const firstStatus = report.checks.find((c) => c.httpStatus > 0)?.httpStatus ?? 200;
    const returnedModel = report.checks.find((c) => c.returnedModel)?.returnedModel ?? null;

    const snap = {
      ok: out.ok,
      elapsedMs: primaryMs,
      httpStatus: firstStatus,
      model: cleanModel,
      returnedModel,
      error: report.nonCompensatoryFailReason ?? out.error,
      testedAt: report.testedAt || new Date().toISOString(),
    };
    const existing = vault.find((v) => v.domain === keyTester.domain);
    appStore.upsertVault({
      domain: keyTester.domain,
      name: keyTester.name,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      note: existing?.note || "",
      model: cleanModel,
      protocol: report.protocol === "anthropic" ? "anthropic" : "openai",
      lastTest: snap,
    });
    appStore.logMonitor({
      domain: keyTester.domain,
      name: keyTester.name,
      kind: "key_test",
      ok: out.ok,
      ms: primaryMs,
      detail: `${cleanModel} · ${report.tier.toUpperCase()} ${report.finalVerdict}（真实度 ${report.authScore} / 智商 ${report.iqScore}）`,
    });
    setSavedConfirmed(true);
  };

  const handleSelectModel = (nextModel: string) => {
    setModel(nextModel);
    if (!nextModel.toLowerCase().includes("claude") && protocol === "anthropic") {
      setProtocol(mode === "suite" ? "auto" : "openai");
    }
  };

  const resolveTelemetryTarget = (): string | null => {
    if (keyTester.siteToken && keyTester.siteToken.startsWith("rp_")) return keyTester.siteToken;
    if (keyTester.domain && (keyTester.domain.startsWith("rp_") || !keyTester.domain.includes("*"))) {
      return keyTester.domain;
    }
    return resolvedStationDomain || null;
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

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!baseUrl.trim() || !apiKey.trim() || !model.trim()) return;

    setLoading(true);
    setRes(null);
    setSuiteRes(null);
    setSuiteErr(null);
    setSavedConfirmed(false);
    setTelemetrySent(false);
    setManualPublished(false);
    setPublishErr(null);

    if (mode === "suite") {
      const fxRaw = declaredFxCny.trim();
      const fxVal = fxRaw ? Number(fxRaw) : undefined;
      if (fxRaw && (!Number.isFinite(fxVal) || fxVal! <= 0 || fxVal! > 100)) {
        setSuiteErr("宣称汇率须为 (0, 100] 之间的正数（单位：元 / $1 额度）");
        setLoading(false);
        return;
      }

      try {
        const out = await verifySuiteApiKey({
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
          protocol,
          tier,
          contextTokens,
          canonicalGroup: canonicalGroup.trim() || "default",
          stationDomain: resolvedStationDomain || undefined,
          publishToCommons,
          ...(fxVal !== undefined ? { declaredFxCny: fxVal } : {}),
          ...(balanceProbeUrl.trim() ? { balanceProbeUrl: balanceProbeUrl.trim() } : {}),
          ...(sessionCredential.trim() ? { sessionCredential: sessionCredential.trim() } : {}),
        });
        setSuiteRes(out);
        if (out.report) {
          saveLocalVerifyReport(out.report);
        }
        if (out.commonsPublished) {
          setManualPublished(true);
          void qc.invalidateQueries({ queryKey: ["verify-commons-hit"] });
          void qc.invalidateQueries({ queryKey: ["verify-commons"] });
        }
        // Honesty guarantee: ONLY write to vault when verification succeeded AND user explicitly checked saveToVault
        if (out.ok && saveToVault) {
          persistWorkingSuiteKey(out);
        }

        const firstStatus = out.report.checks.find((c) => c.httpStatus > 0)?.httpStatus;
        const toolCheck = out.report.checks.find((c) => c.id === "tool");
        const cacheCheck = out.report.checks.find((c) => c.id === "cache");
        submitAnonymousTelemetry({
          model: model.trim(),
          ok: out.ok,
          httpStatus: firstStatus,
          ttftMs: out.report.ttftP50Ms ?? null,
          toolOk: toolCheck ? toolCheck.status === "pass" : null,
          cacheHit: cacheCheck ? (cacheCheck.cacheReadTokens ?? 0) > 0 : null,
        });
      } catch (err) {
        setSuiteErr(err instanceof Error ? err.message : "开源分级验真请求失败，请检查参数或网络后重试");
      } finally {
        setLoading(false);
      }
      return;
    }

    try {
      const quickProto = resolveQuickProtocol(protocol, model.trim());
      const out = await verifyApiKey({
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim(),
        model: model.trim(),
        protocol: quickProto,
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

  const handleCopyReportJson = async (report: VerifyReportV2) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      setPublishErr("浏览器未授予剪贴板权限，请手动展开导出");
    }
  };

  const handlePublishToCommons = async (report: VerifyReportV2) => {
    if (publishingPool || manualPublished) return;
    setPublishingPool(true);
    setPublishErr(null);
    try {
      const out = await publishVerifyToCommons(report);
      if (out.published) {
        setManualPublished(true);
        void qc.invalidateQueries({ queryKey: ["verify-commons-hit"] });
        void qc.invalidateQueries({ queryKey: ["verify-commons"] });
      } else {
        setPublishErr(out.reason || out.message || "暂未能发布到公共复用池");
      }
    } catch (err) {
      setPublishErr(err instanceof Error ? err.message : "发布到公共复用池失败");
    } finally {
      setPublishingPool(false);
    }
  };

  const report = suiteRes?.report ?? null;
  const verdictMeta = report ? VERDICT_META[report.finalVerdict] : null;
  const isPublishedToPool = Boolean(suiteRes?.commonsPublished || manualPublished || report?.isPublicPool);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/50 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-xl flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 shrink-0 text-blue-600" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-sm font-bold text-slate-900 dark:text-white">
                  现场测 Key · {keyTester.name}
                </h3>
                {keyTester.revealing && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                    <Loader2 className="h-2.5 w-2.5 animate-spin" /> 解锁地址中
                  </span>
                )}
              </div>
              <p className="truncate text-[11.5px] text-slate-500">
                支持开源分级验真（L0–L3）与 1s 快速连通 · Esc 可关闭
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => appStore.closeKeyTester()}
            aria-label="关闭测 Key 抽屉"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleRun} className="flex flex-1 flex-col gap-3.5 overflow-y-auto p-5">
          {keyTester.revealError && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/75 px-3 py-2 text-[11.5px] text-amber-800 dark:border-amber-900 dark:bg-amber-950/35 dark:text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{keyTester.revealError}（可直接在下方手动修改接口地址）</span>
            </div>
          )}

          {/* Mode Switcher */}
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => setMode("quick")}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-all ${
                  mode === "quick"
                    ? "bg-white text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                }`}
              >
                <Zap className="h-3.5 w-3.5" />
                快速连通（1s）
              </button>
              <button
                type="button"
                onClick={() => setMode("suite")}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold transition-all ${
                  mode === "suite"
                    ? "bg-white text-blue-600 shadow-xs dark:bg-slate-800 dark:text-blue-400"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                开源分级验真（L0–L3）
              </button>
            </div>

            {/* Tier Picker (Tab 2) */}
            {mode === "suite" && (
              <div className="rounded-xl border border-blue-200/80 bg-blue-50/50 p-3 dark:border-blue-900/70 dark:bg-blue-950/25">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11.5px] font-bold text-blue-900 dark:text-blue-200">
                    选择开源分级验真档位（非补偿硬门禁）
                  </span>
                  <span
                    title={
                      l4Spec?.tagline ||
                      "Phase 2 异步 Runner 队列上线：10 路并发压测 + EvalPlus 隔离沙盒 + 官方直连 Reference Oracle 5 维对照"
                    }
                    className="inline-flex cursor-help items-center gap-1 rounded-full border border-slate-300/90 bg-white/80 px-2 py-0.5 text-[10.5px] font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    <Lock className="h-3 w-3 text-amber-600" />
                    L4 Oracle对照（Phase 2）
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  {EXECUTABLE_TIERS.map((item) => {
                    const active = tier === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setTier(item.id)}
                        className={`flex flex-col items-start rounded-lg border px-2.5 py-2 text-left transition-all ${
                          active
                            ? "border-blue-500 bg-white text-blue-700 shadow-2xs ring-1 ring-blue-500/30 dark:border-blue-500 dark:bg-slate-900 dark:text-blue-300"
                            : "border-slate-200/90 bg-white/60 text-slate-700 hover:bg-white dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300"
                        }`}
                      >
                        <span className="text-[11.5px] font-bold leading-tight">{item.shortTitle}</span>
                        <span className="mt-0.5 font-mono text-[10px] text-slate-500 dark:text-slate-400">
                          {item.subLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <p className="mt-2 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                  <span className="font-semibold text-blue-700 dark:text-blue-300">{selectedTierSpec.name}：</span>
                  {selectedTierSpec.tagline}
                </p>
              </div>
            )}

            {/* 24h Shared Reuse Pool Fresh Hit Banner */}
            {mode === "suite" && freshHit && (
              <div className="rounded-xl border border-indigo-200 bg-gradient-to-br from-indigo-50/85 via-white to-blue-50/60 p-3 text-xs shadow-2xs dark:border-indigo-900/80 dark:from-indigo-950/40 dark:via-slate-900 dark:to-blue-950/30">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                      <span className="font-bold text-indigo-950 dark:text-indigo-100">
                        24h 共享复用池命中 · 可免重复试错
                      </span>
                      <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${VERDICT_META[freshHit.finalVerdict].badgeCls}`}>
                        {freshHit.finalVerdict}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] tnum">
                      <span className="font-semibold text-slate-800 dark:text-slate-100">
                        真实度 {freshHit.authScore} / 智商 {freshHit.iqScore}
                      </span>
                      <span className="rounded bg-white px-1.5 py-0.5 text-[10.5px] font-semibold text-indigo-700 ring-1 ring-indigo-200 dark:bg-slate-950 dark:text-indigo-300 dark:ring-indigo-800">
                        {formatAuthoritativeLevel(freshHit.authoritativeLevel, freshHit.testMode)}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">
                        复用 {freshHit.reuseCount} 次 · {formatRelativeTime(freshHit.testedAt) || "24h 内"}
                      </span>
                    </div>
                  </div>
                </div>

                {freshHit.riskBoundaryNote && (
                  <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-200/80 bg-amber-50/75 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <span>{freshHit.riskBoundaryNote}</span>
                  </div>
                )}

                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCommonsDetailOpen((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-white px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50 dark:border-indigo-700 dark:bg-slate-900 dark:text-indigo-300"
                  >
                    {commonsDetailOpen ? "收起详情" : "查详情/调阅"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setForceOwnKey(true);
                      setCommonsDetailOpen(false);
                      if (!apiKey.trim()) {
                        apiKeyInputRef.current?.focus();
                      }
                    }}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      forceOwnKey
                        ? "bg-blue-600 text-white"
                        : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    }`}
                  >
                    {forceOwnKey ? "✓ 已切至自有 Key 实测" : "仍用我的 Key 实测"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      appStore.closeKeyTester();
                      navigate("/verify?tab=reports");
                    }}
                    className="ml-auto inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 hover:underline dark:text-indigo-300"
                  >
                    进复用池完整列表 <ExternalLink className="h-3 w-3" />
                  </button>
                </div>

                {commonsDetailOpen && (
                  <div className="mt-2.5 space-y-1.5 rounded-lg border border-indigo-200/80 bg-white/90 p-2.5 font-mono text-[11px] dark:border-indigo-900/70 dark:bg-slate-950/80">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-500">
                        {freshHit.canonicalModel} · 分组 {freshHit.canonicalGroup} · {freshHit.tier.toUpperCase()} ({freshHit.protocol})
                      </span>
                      <span className={freshHit.signatureValid ? "font-bold text-emerald-600" : "font-bold text-rose-600"}>
                        {freshHit.signatureValid ? "✓ 平台签章有效" : "✕ 签章异常"}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 pt-1 tnum">
                      <div>
                        <span className="block font-sans text-[10px] text-slate-400">TTFT P50</span>
                        <span className="font-bold text-slate-800 dark:text-slate-100">
                          {freshHit.ttftP50Ms != null ? `${freshHit.ttftP50Ms}ms` : "—"}
                        </span>
                      </div>
                      <div>
                        <span className="block font-sans text-[10px] text-slate-400">TPS 中位</span>
                        <span className="font-bold text-slate-800 dark:text-slate-100">
                          {freshHit.tpsMedian != null ? `${freshHit.tpsMedian}/s` : "—"}
                        </span>
                      </div>
                      <div>
                        <span className="block font-sans text-[10px] text-slate-400">实测汇率 / 偏差</span>
                        <span className="font-bold text-slate-800 dark:text-slate-100">
                          {freshHit.actualFxCny != null ? `¥${freshHit.actualFxCny.toFixed(2)}` : "—"}{" "}
                          {freshHit.billingDeviationPct != null ? `(${formatFxDeviationPct(freshHit.billingDeviationPct)})` : ""}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-1.5 text-[10px] text-slate-400 dark:border-slate-800">
                      <span>报告ID: {freshHit.reportId} · Seed: #{freshHit.promptSeed}</span>
                      <span>有效期至 {new Date(freshHit.ttlExpiresAt).toLocaleString("zh-CN", { hour12: false })}</span>
                    </div>
                    {freshHitDetailQ.data?.report?.checks && freshHitDetailQ.data.report.checks.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1 border-t border-slate-100 pt-1.5 font-sans dark:border-slate-800">
                        {freshHitDetailQ.data.report.checks.map((chk) => {
                          const st = CHECK_STATUS_META[chk.status];
                          return (
                            <span
                              key={chk.id}
                              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${st.badgeCls}`}
                            >
                              {CHECK_DISPLAY_META[chk.id]?.title || chk.title}: {st.label}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Zero-log privacy notice */}
            <div className="flex items-start gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/60 px-3 py-2 text-[11px] leading-relaxed text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/35 dark:text-emerald-200">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>通过无日志内存代理绕开浏览器 CORS 限制，API Key 与对账凭证仅用于本次探测，绝不落盘、绝不记录日志。</span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">接口地址 (Base URL)</label>
            <input
              type="url"
              required
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.example.com"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">API Key</label>
            <input
              ref={apiKeyInputRef}
              type="password"
              required
              placeholder="sk-..."
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                测试模型（点选常用或手动输入）
              </label>
              <span className="text-[11px] text-slate-400">按该站实际售卖模型选择</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {MODEL_PRESETS.map((preset) => {
                const active = model.trim() === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectModel(preset.id)}
                    className={`rounded-lg px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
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
                    className={`rounded-lg px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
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

            <div className="grid grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-[11px] font-medium text-slate-500">自定义模型名</label>
                <input
                  type="text"
                  required
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="输入任意模型名..."
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500">协议格式</label>
                {mode === "suite" ? (
                  <select
                    value={protocol}
                    onChange={(e) => setProtocol(e.target.value as VerifyProtocol)}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="auto">自动识别（按模型路由）</option>
                    <option value="openai">OpenAI Chat 兼容</option>
                    <option value="openai-response">OpenAI Responses</option>
                    <option value="anthropic">Anthropic 原生（Claude）</option>
                    <option value="gemini">Google Gemini 原生</option>
                  </select>
                ) : (
                  <select
                    value={resolveQuickProtocol(protocol, model)}
                    onChange={(e) => setProtocol(e.target.value as "openai" | "anthropic")}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="openai">OpenAI 兼容（通用）</option>
                    <option value="anthropic">Anthropic 原生（仅 Claude）</option>
                  </select>
                )}
              </div>
            </div>
          </div>

          {/* Collapsible Advanced Options for Suite Mode */}
          {mode === "suite" && (
            <div className="rounded-xl border border-slate-200/90 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/45">
              <button
                type="button"
                onClick={() => setAdvancedOpen((o) => !o)}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-bold text-slate-700 hover:text-slate-950 dark:text-slate-200 dark:hover:text-white"
              >
                <span className="flex items-center gap-2">
                  <span>高级参数（RULER 上下文 / 汇率对账 / 入池共享）</span>
                  {hasCustomAdvanced && (
                    <span className="rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                      已配置
                    </span>
                  )}
                </span>
                {advancedOpen ? <ChevronUp className="h-4 w-4 text-slate-400" /> : <ChevronDown className="h-4 w-4 text-slate-400" />}
              </button>

              {advancedOpen && (
                <div className="space-y-3 border-t border-slate-200/80 px-3.5 py-3 text-xs dark:border-slate-800">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        分组名称 (canonicalGroup)
                      </label>
                      <input
                        type="text"
                        value={canonicalGroup}
                        onChange={(e) => setCanonicalGroup(e.target.value)}
                        placeholder="default"
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        宣称汇率 (元 / $1 额度，选填)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        max="100"
                        value={declaredFxCny}
                        onChange={(e) => setDeclaredFxCny(e.target.value)}
                        placeholder="如 1.00 或 7.30"
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                      />
                    </div>
                  </div>

                  {/* L3 Context Tokens Selector */}
                  <div>
                    <div className="flex items-center justify-between">
                      <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        L3 RULER 长文多跳上下文 (contextTokens)
                      </label>
                      <span className="text-[10.5px] text-slate-400">
                        {tier === "l3" ? "当前 L3 已启用" : "切换至 L3 时生效"}
                      </span>
                    </div>
                    <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                      {L3_CONTEXT_OPTIONS.map((tok) => {
                        const active = contextTokens === tok;
                        return (
                          <button
                            key={tok}
                            type="button"
                            onClick={() => setContextTokens(tok)}
                            className={`rounded-lg border py-1 font-mono text-[11px] font-semibold transition-colors ${
                              active
                                ? "border-blue-500 bg-blue-600 text-white"
                                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                            }`}
                          >
                            {tok.toLocaleString()}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Zero-Log /api/user/self Balance Probe */}
                  <div className="rounded-lg border border-slate-200/80 bg-white/90 p-2.5 dark:border-slate-800 dark:bg-slate-900/70">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-700 dark:text-slate-200">
                        <Coins className="h-3.5 w-3.5 text-amber-600" />
                        /api/user/self 余额差分汇率审计（选填）
                      </span>
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                        Zero-Log · 绝不存储
                      </span>
                    </div>
                    <div className="mt-2 space-y-2">
                      <input
                        type="url"
                        value={balanceProbeUrl}
                        onChange={(e) => setBalanceProbeUrl(e.target.value)}
                        placeholder="余额查询接口（如 https://站域名/api/user/self）"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                      />
                      <input
                        type="password"
                        value={sessionCredential}
                        onChange={(e) => setSessionCredential(e.target.value)}
                        placeholder="Session Cookie / Access Token（Zero-Log 仅内存一次性对比）"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>
                  </div>

                  {/* Opt-in Commons Publish */}
                  <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-indigo-200/80 bg-indigo-50/50 p-2.5 dark:border-indigo-900/60 dark:bg-indigo-950/25">
                    <input
                      type="checkbox"
                      checked={publishToCommons}
                      onChange={(e) => setPublishToCommons(e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span className="text-[11px] font-semibold leading-snug text-indigo-950 dark:text-indigo-200">
                      授权脱敏结果入公共复用池（共摊折让预览，绝不上传 Key）
                    </span>
                  </label>
                </div>
              )}
            </div>
          )}

          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/50">
            <input
              type="checkbox"
              checked={saveToVault}
              onChange={(e) => setSaveToVault(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            <div className="leading-snug">
              <span className="font-bold text-slate-800 dark:text-slate-100">测通后保存到我的本机密钥本 (Vault)</span>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                默认不勾选（仅临时探测）；测试失败或未勾选时绝不写入本机存储。
              </p>
            </div>
          </label>

          {authToken && (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/50 px-3 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-950/40">
              <input
                type="checkbox"
                checked={shareTelemetry}
                onChange={(e) => setShareTelemetry(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              <div className="leading-snug">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  匿名贡献脱敏耗时到社区实测探活
                </span>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  仅回传站点状态码、TTFT/Tool/缓存结果（严禁且物理拒收任何 API Key 或明文内容）。
                  {telemetrySent && (
                    <span className="ml-1 font-semibold text-emerald-600 dark:text-emerald-400">✓ 本次已贡献</span>
                  )}
                </p>
              </div>
            </label>
          )}

          <button
            type="submit"
            disabled={loading}
            className="mt-0.5 inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : mode === "suite" ? (
              <ShieldCheck className="h-4 w-4" />
            ) : (
              <Zap className="h-4 w-4" />
            )}
            {loading
              ? mode === "suite"
                ? `正在执行 ${tier.toUpperCase()} 开源分级验真...`
                : "正在连接测试..."
              : mode === "suite"
                ? `启动 ${tier.toUpperCase()} 开源分级验真`
                : "立即测速与连通性"}
          </button>

          {/* Quick check result */}
          {res && (
            <div
              className={`mt-1 rounded-xl border p-4 text-xs ${
                res.ok
                  ? "border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/40"
                  : "border-rose-200 bg-rose-50/70 dark:border-rose-900 dark:bg-rose-950/40"
              }`}
            >
              <div className="flex items-center justify-between font-bold">
                <span
                  className={`inline-flex items-center gap-1.5 ${
                    res.ok ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {res.ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                  {res.ok ? "测试通过，可正常对话" : `连接失败 (HTTP ${res.httpStatus || "超时"})`}
                </span>
                <span className="font-mono tnum">{fmtSecZh(res.elapsedMs)}</span>
              </div>
              {res.returnedModel && (
                <div className="mt-2 text-slate-600 dark:text-slate-300">
                  实际返回模型：<code className="font-mono font-semibold">{res.returnedModel}</code>
                </div>
              )}
              <div className="mt-1.5 rounded-lg bg-white/80 p-2 font-mono text-[11px] text-slate-700 break-all dark:bg-slate-950/70 dark:text-slate-300">
                {res.error || res.replyPreview}
              </div>

              {res.ok ? (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-emerald-200/70 pt-2 text-[11px] dark:border-emerald-900/60">
                  {savedConfirmed ? (
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                      ✓ 已按你的勾选保存到本机密钥本
                    </span>
                  ) : (
                    <>
                      <span className="text-slate-500 dark:text-slate-400">本次未留存密钥（纯临时测试）</span>
                      <button
                        type="button"
                        onClick={() => persistWorkingKey(res)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 font-bold text-white hover:bg-emerald-700"
                      >
                        <BookmarkPlus className="h-3 w-3" /> 存入本机密钥本
                      </button>
                    </>
                  )}
                </div>
              ) : (
                <div className="mt-2 text-[11px] text-rose-600/90 dark:text-rose-400">
                  本次测试未成功，系统未保存任何密钥记录。若该站不支持当前模型，请切换上方模型重试。
                </div>
              )}
            </div>
          )}

          {/* Suite Error */}
          {suiteErr && (
            <div className="rounded-xl border border-rose-200 bg-rose-50/75 p-3.5 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
              <div className="flex items-center gap-1.5 font-bold">
                <XCircle className="h-4 w-4 shrink-0" /> 开源分级验真请求异常
              </div>
              <p className="mt-1 font-mono text-[11px] break-all">{suiteErr}</p>
            </div>
          )}

          {/* Suite Rich Report Result UI */}
          {suiteRes && report && verdictMeta && (
            <div className="mt-1 space-y-3">
              {/* Non-compensatory Verdict Banner */}
              <div className={`rounded-xl border p-3.5 text-xs ${verdictMeta.bannerCls}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[11px] font-bold ${verdictMeta.badgeCls}`}>
                      {report.finalVerdict === "PASS" ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : report.finalVerdict === "PARTIAL" ? (
                        <AlertTriangle className="h-3.5 w-3.5" />
                      ) : (
                        <ShieldAlert className="h-3.5 w-3.5" />
                      )}
                      {verdictMeta.label}
                    </span>
                    <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10.5px] font-bold uppercase text-slate-700 dark:bg-slate-950/70 dark:text-slate-200">
                      {report.tier}
                    </span>
                    <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-700 dark:bg-slate-950/70 dark:text-slate-200">
                      {formatAuthoritativeLevel(report.authoritativeLevel, report.testMode)}
                    </span>
                  </div>
                  <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10.5px] uppercase text-slate-600 dark:bg-slate-950/70 dark:text-slate-300">
                    {report.protocol}
                  </span>
                </div>

                {report.nonCompensatoryFailReason && (
                  <div className="mt-2 rounded-lg border border-rose-200/80 bg-white/90 px-2.5 py-2 text-[11px] font-semibold text-rose-700 dark:border-rose-900 dark:bg-slate-950/80 dark:text-rose-300">
                    硬门禁阻断原因：{report.nonCompensatoryFailReason}
                  </div>
                )}

                {suiteRes.error && (
                  <div className="mt-2 rounded-lg bg-white/85 p-2 font-mono text-[11px] text-rose-700 break-all dark:bg-slate-950/70 dark:text-rose-300">
                    {suiteRes.error}
                  </div>
                )}

                {/* Scores */}
                <div className="mt-2.5 grid grid-cols-3 gap-2 tnum">
                  <div className="rounded-lg bg-white/85 px-2.5 py-2 dark:bg-slate-950/70">
                    <div className="text-[10px] text-slate-500">真实度 authScore</div>
                    <div className="mt-0.5 font-mono text-base font-extrabold text-slate-900 dark:text-white">
                      {report.authScore}
                      <span className="text-[10px] font-normal text-slate-400"> /100</span>
                    </div>
                  </div>
                  <div className="rounded-lg bg-white/85 px-2.5 py-2 dark:bg-slate-950/70">
                    <div className="text-[10px] text-slate-500">智商遵循 iqScore</div>
                    <div className="mt-0.5 font-mono text-base font-extrabold text-slate-900 dark:text-white">
                      {report.iqScore}
                      <span className="text-[10px] font-normal text-slate-400"> /100</span>
                    </div>
                  </div>
                  <div className="rounded-lg bg-white/85 px-2.5 py-2 dark:bg-slate-950/70">
                    <div className="text-[10px] text-slate-500">综合评分</div>
                    <div className={`mt-0.5 font-mono text-base font-extrabold ${verdictMeta.textCls}`}>
                      {report.overallScore}
                      <span className="text-[10px] font-normal text-slate-400"> /100</span>
                    </div>
                  </div>
                </div>

                {/* Latency + Seed + HMAC Signature Seal */}
                <div className="mt-2 space-y-1 rounded-lg bg-white/80 px-2.5 py-2 font-mono text-[10.5px] text-slate-600 dark:bg-slate-950/70 dark:text-slate-300">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Seed: <strong className="text-slate-900 dark:text-white">#{report.promptSeed}</strong> · 分组 {report.canonicalGroup}
                    </span>
                    <span className="tnum">
                      TTFT P50 {report.ttftP50Ms != null ? `${report.ttftP50Ms}ms` : "—"} · TPS{" "}
                      {report.tpsMedian != null ? `${report.tpsMedian}/s` : "—"}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-1 dark:border-slate-800">
                    <span className="truncate">
                      签章：{report.signature.alg} · {report.signature.keyId} ·{" "}
                      <strong className="text-emerald-700 dark:text-emerald-300">{report.signature.sigPrefix}</strong>
                    </span>
                    <span className="text-[10px] text-slate-400">{report.reportId}</span>
                  </div>
                </div>

                {/* Report Actions */}
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyReportJson(report)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    {copiedJson ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedJson ? "已复制签章 JSON" : "复制签章报告 JSON"}
                  </button>
                  <button
                    type="button"
                    disabled={publishingPool || isPublishedToPool}
                    onClick={() => void handlePublishToCommons(report)}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition-colors ${
                      isPublishedToPool
                        ? "bg-emerald-600/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300"
                        : "bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60"
                    }`}
                  >
                    {publishingPool ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : isPublishedToPool ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : (
                      <Share2 className="h-3.5 w-3.5" />
                    )}
                    {isPublishedToPool ? "✓ 已发布至复用池" : "一键发布复用池"}
                  </button>
                  {publishErr && <span className="text-[11px] font-semibold text-rose-600">{publishErr}</span>}
                </div>
              </div>

              {/* Checklist Cards per Executed Check */}
              {report.checks.length > 0 && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {report.checks.map((check) => {
                    const meta = CHECK_DISPLAY_META[check.id];
                    const st = CHECK_STATUS_META[check.status];
                    const metricRows = renderCheckSpecificMetrics(check, report);
                    return (
                      <div key={check.id} className={`flex flex-col justify-between rounded-xl border p-3 text-xs ${st.cardCls}`}>
                        <div>
                          <div className="flex items-start justify-between gap-1.5">
                            <div className="min-w-0">
                              <div className="truncate font-bold text-slate-900 dark:text-slate-100">
                                {meta?.title || check.title}
                              </div>
                              <div className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                                {check.benchmarkBasis || meta?.subtitle}
                              </div>
                            </div>
                            <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${st.badgeCls}`}>
                              {st.label}
                              {check.score != null && (
                                <span className="font-mono">
                                  {" "}
                                  {check.score}/{check.maxScore}
                                </span>
                              )}
                            </span>
                          </div>

                          <div className="mt-2 grid grid-cols-2 gap-1.5 rounded-lg bg-white/85 p-2 font-mono text-[10.5px] tnum dark:bg-slate-950/65">
                            {metricRows.map((row) => (
                              <div key={row.label} className="min-w-0">
                                <div className="truncate font-sans text-[10px] text-slate-500">{row.label}</div>
                                <div
                                  className={`truncate font-bold ${
                                    row.tone === "ok"
                                      ? "text-emerald-700 dark:text-emerald-300"
                                      : row.tone === "bad"
                                        ? "text-rose-700 dark:text-rose-300"
                                        : "text-slate-900 dark:text-slate-100"
                                  }`}
                                  title={row.value}
                                >
                                  {row.value}
                                </div>
                              </div>
                            ))}
                          </div>

                          <p className="mt-2 text-[11px] leading-relaxed text-slate-700 dark:text-slate-300">
                            {check.detail}
                          </p>
                        </div>

                        <div className="mt-2 flex items-center justify-between gap-1 border-t border-slate-200/70 pt-1.5 font-mono text-[10px] text-slate-500 dark:border-slate-800/80 dark:text-slate-400">
                          <span className="truncate">
                            {check.returnedModel ? `model: ${check.returnedModel}` : `HTTP ${check.httpStatus || "—"}`}
                          </span>
                          <span className="shrink-0 tnum">{fmtSecZh(check.elapsedMs) || `${check.elapsedMs}ms`}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Vault & Local Archive Footer */}
              <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/75 px-3.5 py-2.5 text-[11px] dark:border-slate-800 dark:bg-slate-950/50">
                <div className="flex flex-wrap items-center justify-between gap-2 text-slate-600 dark:text-slate-300">
                  <span>✓ 已自动保存脱敏签章报告至本机「验真报告库」(不含 API Key)</span>
                  <button
                    type="button"
                    onClick={() => {
                      appStore.closeKeyTester();
                      navigate("/verify?tab=reports");
                    }}
                    className="font-bold text-blue-600 hover:underline dark:text-blue-400"
                  >
                    查看归档报告 →
                  </button>
                </div>

                {suiteRes.ok ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2 dark:border-slate-800">
                    {savedConfirmed ? (
                      <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                        ✓ 已按你的勾选保存到本机密钥本 (Vault)
                      </span>
                    ) : (
                      <>
                        <span className="text-slate-500 dark:text-slate-400">本次未留存 API Key（纯临时分级验真）</span>
                        <button
                          type="button"
                          onClick={() => persistWorkingSuiteKey(suiteRes)}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 font-bold text-white hover:bg-emerald-700"
                        >
                          <BookmarkPlus className="h-3 w-3" /> 存入本机密钥本
                        </button>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="border-t border-slate-200/70 pt-1.5 text-rose-600/90 dark:border-slate-800 dark:text-rose-400">
                    本次分级验真未通过，系统未保存 API Key 到密钥本。
                  </div>
                )}
              </div>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
