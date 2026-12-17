import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  ExternalLink,
  Grid2x2,
  Image as ImageIcon,
  KeyRound,
  Layers,
  MonitorUp,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import {
  createProcurementStationToken,
  exportProcurementNewApiChannel,
  fetchProcurementScreenshotBlobUrl,
  inspectProcurementCandidateLive,
  openProcurementLoggedInBrowser,
  probeProcurementStationModel,
  type LivePostLoginInspectResponse,
  type LivePostLoginPricingRow,
  type LiveProbeModelResponse,
  type ProcurementCandidateRow,
  type ProcurementProjectSummary,
} from "../lib/api";
import { appStore } from "../lib/store";

interface Props {
  secret: string;
  project: ProcurementProjectSummary;
  candidate: ProcurementCandidateRow & {
    ledgerEvidence?: {
      tier: string; stage: string; status: string; updated_at: string; samples_20plus_ok: number;
      receipt_tri_match_ok: number; effective_cny_rate: number | null;
    };
  };
  onClose: () => void;
  onApplyVerifiedToDecision: (payload: {
    domain: string;
    kind: "call" | "token";
    group: string;
    rawModel: string;
    unitCny: number | null;
    outputCny: number | null;
    rateCny: number;
    testKeyReady: boolean;
    testKeyGroup: string;
    modelMissing: boolean;
  }) => void;
}

type InspectorTab = "matched" | "catalog" | "groups" | "tokens_shots" | "live_probe";

export function ProcurementLiveConsoleModal({
  secret,
  project,
  candidate,
  onClose,
  onApplyVerifiedToDecision,
}: Props) {
  const ledger = candidate.ledgerEvidence;
  const [tab, setTab] = useState<InspectorTab>("matched");
  const [loading, setLoading] = useState(false);
  const [errMsg, setErrMsg] = useState("");
  const [launchToast, setLaunchToast] = useState("");
  const [launchingView, setLaunchingView] = useState<string | null>(null);
  const [liveData, setLiveData] = useState<LivePostLoginInspectResponse | null>(null);

  const [manualUser, setManualUser] = useState("");
  const [manualPass, setManualPass] = useState("");
  const [showCredForm, setShowCredForm] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState("");

  const [shotUrls, setShotUrls] = useState<Record<string, string>>({});

  // Create isolated group Key state (standard New API channel source)
  const [newKeyGroup, setNewKeyGroup] = useState("default");
  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyQuotaCny, setNewKeyQuotaCny] = useState("10");
  const [newKeyUnlimited, setNewKeyUnlimited] = useState(false);
  const [creatingKey, setCreatingKey] = useState(false);

  // Live automated model probe & billing check state
  const [probeModel, setProbeModel] = useState(project.modelSlug || "gpt-6.3-astra");
  const [probeTokenId, setProbeTokenId] = useState<string>("");
  const [probeGroup, setProbeGroup] = useState<string>("");
  const [probeRuns, setProbeRuns] = useState<number>(3);
  const [probingModel, setProbingModel] = useState(false);
  const [probeResult, setProbeResult] = useState<LiveProbeModelResponse | null>(null);
  const [probeErr, setProbeErr] = useState("");

  const runLiveInspect = async (uOverride?: string, pOverride?: string) => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await inspectProcurementCandidateLive(secret, {
        domain: candidate.domain,
        projectId: project.id,
        modelSlug: project.modelSlug,
        ...(uOverride ? { username: uOverride, password: pOverride || "" } : {}),
      });
      setLiveData(res);
      if (!res.loginOk) {
        setShowCredForm(true);
      } else {
        const firstGroup =
          res.matchedModels?.[0]?.bestGroup || res.usableGroups?.[0]?.group || "default";
        setNewKeyGroup(firstGroup);
        const preferredModel =
          res.matchedModels?.find((m) => m.modelName === "gpt-6.3-astra")?.modelName ||
          res.matchedModels?.[0]?.modelName ||
          project.modelSlug ||
          "gpt-6.3-astra";
        setProbeModel(preferredModel);
        if (res.tokens?.[0]?.id != null) {
          setProbeTokenId(String(res.tokens[0].id));
          setProbeGroup(res.tokens[0].group || firstGroup);
        }
      }
    } catch (e: unknown) {
      setErrMsg(e instanceof Error ? e.message : "实时登录探针调用失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void runLiveInspect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidate.domain, project.id]);

  // Load authenticated blob URLs for Stage 2.5 screenshots when available
  useEffect(() => {
    let cancelled = false;
    const createdUrls: string[] = [];
    const shots = liveData?.screenshots ?? [];
    if (shots.length === 0) {
      setShotUrls({});
      return;
    }
    (async () => {
      const next: Record<string, string> = {};
      for (const s of shots) {
        try {
          const bUrl = await fetchProcurementScreenshotBlobUrl(secret, s, candidate.domain);
          if (cancelled) {
            URL.revokeObjectURL(bUrl);
            return;
          }
          createdUrls.push(bUrl);
          next[`${s.runId}/${s.file}`] = bUrl;
        } catch {
          // ignore missing image
        }
      }
      if (!cancelled) setShotUrls(next);
    })();
    return () => {
      cancelled = true;
      for (const u of createdUrls) URL.revokeObjectURL(u);
    };
  }, [liveData?.screenshots, candidate.domain, secret]);

  const handleCreateIsolatedKey = async () => {
    setCreatingKey(true);
    setLaunchToast("");
    setErrMsg("");
    try {
      const res = await createProcurementStationToken(secret, {
        domain: candidate.domain,
        group: newKeyGroup || "default",
        name: newKeyName.trim() || undefined,
        quotaCny: Number(newKeyQuotaCny) || 10,
        unlimitedQuota: newKeyUnlimited,
      });
      setLaunchToast(
        `已为 ${candidate.domain} 创建分组「${res.token?.group}」隔离 Key（${res.token?.keyMasked}），并已写入本地私有库`,
      );
      setNewKeyName("");
      await runLiveInspect();
    } catch (e: unknown) {
      setErrMsg(e instanceof Error ? e.message : "创建隔离 Key 失败");
    } finally {
      setCreatingKey(false);
    }
  };

  const handleCopyNewApiChannel = async (tokenId?: number | string | null, group?: string) => {
    setLaunchToast("");
    setErrMsg("");
    try {
      const models = (liveData?.matchedModels ?? [])
        .filter((m) => !group || m.enableGroups.includes(group))
        .map((m) => m.modelName);
      const res = await exportProcurementNewApiChannel(secret, {
        domain: candidate.domain,
        tokenId: tokenId ?? undefined,
        group: group || "default",
        models: models.length > 0 ? models : [probeModel || project.modelSlug],
      });
      await navigator.clipboard.writeText(JSON.stringify(res.channelJson, null, 2));
      setLaunchToast(
        `已复制标准 New API 上游渠道 JSON（分组 ${res.upstreamGroup} · 密钥 ${res.keyMasked}），可直接导入到您的 New API 后台`,
      );
    } catch (e: unknown) {
      setErrMsg(e instanceof Error ? e.message : "导出 New API 渠道配置失败");
    }
  };

  const handleRunLiveProbe = async (overrideModel?: string, overrideTokenId?: string, overrideGroup?: string) => {
    const targetM = (overrideModel ?? probeModel).trim();
    if (!targetM) return;
    setTab("live_probe");
    setProbeModel(targetM);
    if (overrideTokenId !== undefined) setProbeTokenId(overrideTokenId);
    if (overrideGroup !== undefined) setProbeGroup(overrideGroup);
    setProbingModel(true);
    setProbeErr("");
    try {
      const res = await probeProcurementStationModel(secret, {
        domain: candidate.domain,
        model: targetM,
        tokenId: (overrideTokenId ?? probeTokenId) || undefined,
        group: (overrideGroup ?? probeGroup) || undefined,
        runs: probeRuns,
        protocol: "auto",
      });
      setProbeResult(res);
    } catch (e: unknown) {
      setProbeErr(e instanceof Error ? e.message : "自动化实测调用失败");
    } finally {
      setProbingModel(false);
    }
  };

  const handleOpenDesktopBrowser = async (targetView: "pricing" | "topup" | "token" | "overview") => {
    setLaunchingView(targetView);
    setLaunchToast("");
    try {
      const res = await openProcurementLoggedInBrowser(secret, candidate.domain, targetView);
      setLaunchToast(res.message || `已在桌面弹出 ${candidate.domain} 的已登录后台窗口`);
    } catch {
      // Fallback to standard browser tab if local companion is offline
      const fallbackUrl =
        targetView === "topup"
          ? candidate.topupUrl
          : targetView === "pricing"
            ? candidate.pricingUrl
            : candidate.loginUrl;
      window.open(fallbackUrl, "_blank", "noopener,noreferrer");
      setLaunchToast("本地桌面开窗桥未就绪，已在新标签页打开该站后台入口");
    } finally {
      setLaunchingView(null);
    }
  };

  const filteredCatalog = useMemo(() => {
    const list = liveData?.catalogModels ?? [];
    const q = catalogQuery.trim().toLowerCase();
    if (!q) return list.slice(0, 120);
    return list
      .filter(
        (m) =>
          m.modelName.toLowerCase().includes(q) ||
          m.bestGroup.toLowerCase().includes(q) ||
          m.billingExpr.toLowerCase().includes(q),
      )
      .slice(0, 120);
  }, [liveData?.catalogModels, catalogQuery]);

  const bestMatched: LivePostLoginPricingRow | null = useMemo(() => {
    const list = (liveData?.matchedModels ?? []).filter((m) => m.usableInAccount && !m.isDefault375Trap);
    return list[0] ?? null;
  }, [liveData?.matchedModels]);

  const walletRate = liveData?.wallet?.walletRateCnyPerUsd ?? candidate.walletRate ?? null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-3 backdrop-blur-xs sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        {/* Top Bar */}
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 bg-slate-50/80 px-5 py-4 dark:border-slate-800 dark:bg-slate-950/60">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-indigo-600 px-2 py-0.5 text-[11px] font-bold text-white">
                登录态后台实况透视
              </span>
              <h3 className="text-lg font-extrabold text-slate-900 dark:text-white">
                {candidate.domain}
                {liveData?.systemName && liveData.systemName !== candidate.domain
                  ? ` · ${liveData.systemName}`
                  : ""}
              </h3>
              {liveData?.loginOk ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  实时登录成功 {liveData.autoRegistered ? "(新自动建号)" : "(密码库会话)"}
                </span>
              ) : liveData?.captchaRequired ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  有人机验证门禁（不自动绕过）
                </span>
              ) : null}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              当前核验专项：<b>{project.title}</b>（<code>{project.modelSlug}</code>）
              {liveData?.fetchedAt ? ` · 后台实时拉取时间：${liveData.fetchedAt}` : ""}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void runLiveInspect()}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              重新登录拉取
            </button>
            <button
              type="button"
              onClick={() => setShowCredForm((v) => !v)}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <KeyRound className="h-3.5 w-3.5" />
              指定测试账号
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Desktop One-Click Logged-In Browser Launcher Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-100 bg-indigo-50/70 px-5 py-2.5 text-xs dark:border-indigo-950 dark:bg-indigo-950/30">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                appStore.openMiniBrowser(candidate.domain, liveData?.systemName || candidate.domain);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-3 py-1 text-[11.5px] font-bold text-white shadow-2xs hover:bg-teal-700"
              title="使用 RelayPrice 4窗站内伴侣插件，直接在当前网页内嵌小窗查看该站"
            >
              <Grid2x2 className="h-3.5 w-3.5" />
              站内开窗（4窗伴侣插件）
            </button>
            <span className="inline-flex items-center gap-1 font-bold text-indigo-900 dark:text-indigo-200">
              <MonitorUp className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              或桌面弹窗（自动注入会话）：
            </span>
            {(
              [
                { id: "pricing", label: "打开模型价格后台" },
                { id: "topup", label: "打开钱包充值页" },
                { id: "token", label: "打开 API 令牌页" },
                { id: "overview", label: "打开控制台总览" },
              ] as const
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                disabled={launchingView !== null}
                onClick={() => void handleOpenDesktopBrowser(btn.id)}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11.5px] font-semibold text-white shadow-2xs hover:bg-indigo-700 disabled:opacity-50"
              >
                {launchingView === btn.id ? "启动窗口中..." : btn.label}
                <ExternalLink className="h-3 w-3" />
              </button>
            ))}
          </div>

          {liveData?.loginOk && walletRate != null && (
            <button
              type="button"
              onClick={() =>
                onApplyVerifiedToDecision({
                  domain: candidate.domain,
                  kind: bestMatched?.kind ?? candidate.kind,
                  group: bestMatched?.bestGroup ?? candidate.group,
                  rawModel: bestMatched?.modelName ?? candidate.rawModel,
                  unitCny:
                    bestMatched != null
                      ? bestMatched.kind === "call"
                        ? bestMatched.effectiveCallCny
                        : bestMatched.effectiveInCny
                      : candidate.effectiveUnitCny,
                  outputCny: bestMatched?.effectiveOutCny ?? candidate.effectiveOutputCny,
                  rateCny: walletRate,
                  testKeyReady: (liveData.tokens?.length ?? 0) > 0,
                  testKeyGroup: liveData.tokens?.[0]?.group || bestMatched?.bestGroup || "default",
                  modelMissing: (liveData.matchedModels?.length ?? 0) === 0,
                })
              }
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-[11.5px] font-bold text-white hover:bg-emerald-700"
            >
              <Sparkles className="h-3.5 w-3.5" />
              一键回填实核价格与汇率到采购台
            </button>
          )}
        </div>

        {launchToast && (
          <div className="border-b border-emerald-200 bg-emerald-50 px-5 py-2 text-xs font-medium text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
            {launchToast}
          </div>
        )}

        {/* Optional Manual Credentials Form */}
        {showCredForm && (
          <div className="flex flex-wrap items-end gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3 text-xs dark:border-slate-800 dark:bg-slate-900/80">
            <div>
              <label className="block font-semibold text-slate-600 dark:text-slate-300">测试账号用户名</label>
              <input
                value={manualUser}
                onChange={(e) => setManualUser(e.target.value)}
                placeholder={liveData?.usernameHint || "输入该站已注册用户名"}
                className="mt-1 w-48 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-600 dark:text-slate-300">登录密码</label>
              <input
                type="password"
                value={manualPass}
                onChange={(e) => setManualPass(e.target.value)}
                placeholder="输入登录密码（仅存本地私有库）"
                className="mt-1 w-52 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
            <button
              type="button"
              disabled={!manualUser.trim() || !manualPass.trim() || loading}
              onClick={() => void runLiveInspect(manualUser, manualPass)}
              className="rounded-lg bg-blue-600 px-3.5 py-1.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
            >
              登录并拉取后台数据
            </button>
            <span className="text-[11px] text-slate-500">
              提示：凭证仅保存在工作区外部私有 <code>vault-local.json</code>，绝不写入公开快照或代码库。
            </span>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {ledger && (
            <section className="rounded-xl border border-blue-200 bg-blue-50 p-4 leading-5 text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200">
              <h3 className="font-bold">{ledger.tier === "L4" && ledger.samples_20plus_ok && ledger.receipt_tri_match_ok ? "L4 实扣闭环" : "采购核账未闭环"} · {project.modelSlug} / {candidate.group}</h3>
              <p>{ledger.stage} · {ledger.status} · 20 次样本{ledger.samples_20plus_ok ? "达标" : "待核"} · 三单{ledger.receipt_tri_match_ok ? "一致" : "待核"} · 人民币折算率 {ledger.effective_cny_rate ?? "待核"}</p>
              <p>账本更新于 {ledger.updated_at}，不会自动修改采购决策或评分。</p>
            </section>
          )}
          {loading && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-6 text-center text-sm font-semibold text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200">
              正在实时登录 {candidate.domain} 并拉取 `/api/user/self`、`/api/status`、`/api/pricing` 与 `/api/token/` 后台数据...
            </div>
          )}

          {errMsg && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
              <b>探针请求异常：</b> {errMsg}
            </div>
          )}

          {!loading && liveData && !liveData.loginOk && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-4 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              <div className="font-bold">暂未建立自动 HTTP 登录会话</div>
              <p className="mt-1">{liveData.reason || "请在上方输入测试账号或点击上方按钮弹出浏览器窗口登录。"}</p>
            </div>
          )}

          {/* 4 Live Console KPI Cards */}
          {liveData?.loginOk && liveData.account && liveData.wallet && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 dark:border-slate-800 dark:bg-slate-950/50">
                <div className="text-[11px] text-slate-500">登录账户 · 默认分配组</div>
                <div className="mt-1 text-sm font-bold text-slate-900 dark:text-white">
                  {liveData.account.username}{" "}
                  <span className="font-mono text-xs font-normal text-slate-500">
                    (UID #{String(liveData.account.userId ?? "—")})
                  </span>
                </div>
                <div className="mt-1">
                  默认分组：
                  <code className="rounded bg-blue-100 px-1.5 py-0.5 font-semibold text-blue-800 dark:bg-blue-950 dark:text-blue-300">
                    {liveData.account.assignedGroup}
                  </code>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 dark:border-slate-800 dark:bg-slate-950/50">
                <div className="flex items-center gap-1 text-[11px] text-slate-500">
                  <Wallet className="h-3.5 w-3.5" /> 后台实核充值汇率 (`/api/status`)
                </div>
                <div
                  className={`mt-1 text-base font-extrabold tabular-nums ${
                    liveData.wallet.walletRateCnyPerUsd > 1.3
                      ? "text-rose-600 dark:text-rose-400"
                      : liveData.wallet.walletRateCnyPerUsd < 0.9
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-slate-900 dark:text-white"
                  }`}
                >
                  ¥{liveData.wallet.walletRateCnyPerUsd} = $1 额度
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  {liveData.wallet.walletRateCnyPerUsd > 1.3
                    ? "⚠️ 高倍率美元计价陷阱（表面价须乘该汇率！）"
                    : liveData.wallet.walletRateCnyPerUsd < 0.9
                      ? "✨ 折扣充值倍率（实算成本已按此折算）"
                      : "✅ 1:1 人民币直充口径"}
                  {liveData.wallet.topUpLink && (
                    <>
                      {" · "}
                      <a
                        href={liveData.wallet.topUpLink}
                        target="_blank"
                        rel="noreferrer"
                        className="text-blue-600 underline"
                      >
                        发卡网链接
                      </a>
                    </>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 dark:border-slate-800 dark:bg-slate-950/50">
                <div className="text-[11px] text-slate-500">当前钱包余额 · 历史调用</div>
                <div className="mt-1 text-base font-extrabold tabular-nums text-slate-900 dark:text-white">
                  ¥{liveData.account.balanceCny}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  已消耗 ¥{liveData.account.usedCny} · 累计请求 {liveData.account.requestCount} 次
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 dark:border-slate-800 dark:bg-slate-950/50">
                <div className="text-[11px] text-slate-500">登录态模型目录 · 测试令牌</div>
                <div className="mt-1 text-base font-extrabold tabular-nums text-slate-900 dark:text-white">
                  专项匹配 {liveData.matchedModels?.length ?? 0} 款{" "}
                  <span className="text-xs font-normal text-slate-500">/ 全站 {liveData.totalModelsCount ?? 0} 款</span>
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  可见分组 {liveData.usableGroups?.length ?? 0} 个 · 后台 Key {liveData.tokens?.length ?? 0} 把
                </div>
              </div>
            </div>
          )}

          {/* Sub-Tabs */}
          <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setTab("matched")}
              className={`rounded-lg px-3 py-1.5 font-semibold ${
                tab === "matched"
                  ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                  : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              🎯 本专项匹配型号实价 ({liveData?.matchedModels?.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setTab("catalog")}
              className={`rounded-lg px-3 py-1.5 font-semibold ${
                tab === "catalog"
                  ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                  : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              <Search className="mr-1 inline h-3.5 w-3.5" />
              全站登录态价格表 ({liveData?.totalModelsCount ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setTab("groups")}
              className={`rounded-lg px-3 py-1.5 font-semibold ${
                tab === "groups"
                  ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                  : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              <Layers className="mr-1 inline h-3.5 w-3.5" />
              登录态可用分组 & 倍率 ({liveData?.usableGroups?.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setTab("tokens_shots")}
              className={`rounded-lg px-3 py-1.5 font-semibold ${
                tab === "tokens_shots"
                  ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900"
                  : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              <ImageIcon className="mr-1 inline h-3.5 w-3.5" />
              建 Key / New API 渠道 ({liveData?.tokens?.length ?? 0}) & 截图 ({liveData?.screenshots?.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setTab("live_probe")}
              className={`rounded-lg px-3 py-1.5 font-semibold ${
                tab === "live_probe"
                  ? "bg-emerald-700 text-white"
                  : "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
              }`}
            >
              <Activity className="mr-1 inline h-3.5 w-3.5" />
              ⚡ 自动验真与实扣核对
            </button>
          </div>

          {/* TAB 1: Matched Target Models */}
          {tab === "matched" && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              {liveData?.loginOk && (liveData.matchedModels?.length ?? 0) === 0 ? (
                <div className="p-6 text-center text-rose-600 dark:text-rose-400">
                  <b>⚠️ 登录后未找到该专项可用型号！</b> 公开快照虽曾出现报价，但登录真实普通账号后 `/api/pricing` 中无此模型（已下架或仅限内部白名单组）。
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] text-slate-500 dark:bg-slate-950">
                    <tr>
                      <th className="px-3 py-2.5">登录后原始型号名</th>
                      <th className="px-3 py-2.5">计费模式</th>
                      <th className="px-3 py-2.5">最优可用分组 · 分组倍率</th>
                      <th className="px-3 py-2.5">后台原始参数 / `billing_expr` 计费表达式</th>
                      <th className="px-3 py-2.5">实付人民币到手价 (含钱包汇率)</th>
                      <th className="px-3 py-2.5">自动操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(liveData?.matchedModels ?? []).map((m) => (
                      <tr key={m.modelName} className={!m.usableInAccount || m.isDefault375Trap ? "opacity-55 bg-rose-50/30" : ""}>
                        <td className="px-3 py-2.5 font-mono font-bold text-slate-900 dark:text-white">
                          {m.modelName}
                          {!m.usableInAccount && (
                            <span className="ml-1.5 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-700">
                              当前账号分组不可用
                            </span>
                          )}
                          {m.isDefault375Trap && (
                            <span className="ml-1.5 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-700">
                              默认 37.5 未配价陷阱
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          {m.kind === "call" ? (
                            <span className="rounded bg-blue-50 px-1.5 py-0.5 font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                              按次/按张
                            </span>
                          ) : (
                            <span className="rounded bg-purple-50 px-1.5 py-0.5 font-semibold text-purple-700 dark:bg-purple-950 dark:text-purple-300">
                              按量 Token
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <code>{m.bestGroup}</code>{" "}
                          <span className="text-slate-500">(×{m.groupRatio})</span>
                          {(m.groupPrices?.length ?? 0) > 1 ? (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {(m.groupPrices ?? []).slice(0, 6).map((gp) => (
                                <span
                                  key={gp.group}
                                  className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                                >
                                  {gp.group} (×{gp.ratio}):{" "}
                                  <b>
                                    {gp.effectiveCallCny != null
                                      ? `¥${gp.effectiveCallCny}`
                                      : gp.effectiveInCny != null
                                        ? `¥${gp.effectiveInCny}/¥${gp.effectiveOutCny}`
                                        : "—"}
                                  </b>
                                </span>
                              ))}
                            </div>
                          ) : (
                            <div className="mt-0.5 text-[10.5px] text-slate-400">
                              开放组：{m.enableGroups.join(", ")}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px]">
                          {m.billingExpr ? (
                            <div className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
                              expr: {m.billingExpr}
                            </div>
                          ) : m.quotaType === 1 ? (
                            <span>model_price = ${m.modelPriceUsd ?? 0}</span>
                          ) : (
                            <span>
                              ratio = {m.modelRatio ?? 0} / comp = {m.completionRatio ?? 1}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-sm font-extrabold tabular-nums text-emerald-700 dark:text-emerald-300">
                          {m.kind === "call"
                            ? m.effectiveCallCny != null
                              ? `¥${m.effectiveCallCny} (${project.unitLabel})`
                              : "—"
                            : m.effectiveInCny != null
                              ? `¥${m.effectiveInCny} / ¥${m.effectiveOutCny} 每M`
                              : "—"}
                          {m.cacheReadCny != null && (
                            <div className="text-[10.5px] font-medium text-slate-500">缓存读 ¥{m.cacheReadCny}/M</div>
                          )}
                          {m.longContextNote && (
                            <div className="text-[10.5px] font-medium text-amber-700 dark:text-amber-300">
                              {m.longContextNote}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => void handleRunLiveProbe(m.modelName)}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-emerald-700"
                          >
                            <Zap className="h-3 w-3" /> 实测
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* TAB 2: Full Logged-In Model Catalog */}
          {tab === "catalog" && (
            <div className="space-y-2.5">
              <div className="flex items-center gap-2">
                <input
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                  placeholder="搜索该站登录后开放的任意模型名、分组名或 billing_expr..."
                  className="w-full max-w-md rounded-xl border border-slate-300 px-3 py-1.5 dark:border-slate-700 dark:bg-slate-800"
                />
                <span className="text-slate-500">展示前 {filteredCatalog.length} 条</span>
              </div>
              <div className="max-h-96 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] text-slate-500 dark:bg-slate-950">
                    <tr>
                      <th className="px-3 py-2">模型名</th>
                      <th className="px-3 py-2">模式</th>
                      <th className="px-3 py-2">最优组 (倍率)</th>
                      <th className="px-3 py-2">表达式 / 原始价</th>
                      <th className="px-3 py-2">实算人民币价</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredCatalog.map((m) => (
                      <tr key={m.modelName}>
                        <td className="px-3 py-2 font-mono font-semibold">{m.modelName}</td>
                        <td className="px-3 py-2">{m.kind === "call" ? "按次" : "按量"}</td>
                        <td className="px-3 py-2">
                          <code>{m.bestGroup}</code> (×{m.groupRatio})
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                          {m.billingExpr || (m.quotaType === 1 ? `$${m.modelPriceUsd}` : `ratio=${m.modelRatio}`)}
                        </td>
                        <td className="px-3 py-2 font-bold tabular-nums">
                          {m.kind === "call"
                            ? m.effectiveCallCny != null
                              ? `¥${m.effectiveCallCny}/次`
                              : "—"
                            : m.effectiveInCny != null
                              ? `¥${m.effectiveInCny} / ¥${m.effectiveOutCny}`
                              : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 3: Usable Groups */}
          {tab === "groups" && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] text-slate-500 dark:bg-slate-950">
                  <tr>
                    <th className="px-3 py-2.5">登录后可用分组标识 (`usable_group`)</th>
                    <th className="px-3 py-2.5">分组计费倍率 (`group_ratio`)</th>
                    <th className="px-3 py-2.5">后台分组说明</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(liveData?.usableGroups ?? []).map((g) => (
                    <tr key={g.group}>
                      <td className="px-3 py-2 font-mono font-bold">{g.group}</td>
                      <td className="px-3 py-2 font-mono font-semibold text-blue-700 dark:text-blue-300">
                        ×{g.ratio}
                      </td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{g.description || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* TAB 4: Console Tokens, Unified Key Creator, New API Channel Export & Stage 2.5 Screenshots */}
          {tab === "tokens_shots" && (
            <div className="space-y-4">
              {liveData?.loginOk && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 dark:border-indigo-900 dark:bg-indigo-950/30">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h4 className="font-bold text-indigo-950 dark:text-indigo-200">
                      🔑 一键创建分组隔离 Key（直接作为标准 New API 上游渠道接入）
                    </h4>
                    <span className="text-[11px] text-indigo-700 dark:text-indigo-300">
                      调标准 POST /api/token/ · 自动写入本地 vault-local.json
                    </span>
                  </div>
                  <div className="flex flex-wrap items-end gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        绑定上游分组
                      </label>
                      <select
                        value={newKeyGroup}
                        onChange={(e) => setNewKeyGroup(e.target.value)}
                        className="mt-1 w-56 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                      >
                        {(liveData.usableGroups ?? []).length > 0 ? (
                          (liveData.usableGroups ?? []).map((g) => (
                            <option key={g.group} value={g.group}>
                              {g.group} (×{g.ratio})
                            </option>
                          ))
                        ) : (
                          <option value="default">default</option>
                        )}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        令牌备注名（可选）
                      </label>
                      <input
                        value={newKeyName}
                        onChange={(e) => setNewKeyName(e.target.value)}
                        placeholder={`relay-proc-${newKeyGroup.slice(0, 16)}`}
                        className="mt-1 w-48 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        隔离额度（¥）
                      </label>
                      <input
                        type="number"
                        min={1}
                        step={5}
                        disabled={newKeyUnlimited}
                        value={newKeyQuotaCny}
                        onChange={(e) => setNewKeyQuotaCny(e.target.value)}
                        className="mt-1 w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800"
                      />
                    </div>
                    <label className="inline-flex items-center gap-1.5 pb-1.5 text-xs text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={newKeyUnlimited}
                        onChange={(e) => setNewKeyUnlimited(e.target.checked)}
                      />
                      无限额度
                    </label>
                    <button
                      type="button"
                      disabled={creatingKey}
                      onClick={() => void handleCreateIsolatedKey()}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {creatingKey ? "创建中..." : "一键建分组 Key"}
                    </button>
                  </div>
                </div>
              )}

              <div>
                <h4 className="mb-2 font-bold text-slate-800 dark:text-slate-200">
                  后台已创建 API 令牌 (`/api/token/`，每把 Key 即一个可接入的 New API 渠道源)
                </h4>
                {(liveData?.tokens?.length ?? 0) === 0 ? (
                  <div className="rounded-xl border border-slate-200 p-3 text-slate-500 dark:border-slate-800">
                    当前账号暂无令牌，可直接使用上方「一键建分组 Key」创建。
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] text-slate-500 dark:bg-slate-950">
                        <tr>
                          <th className="px-3 py-2">令牌名称</th>
                          <th className="px-3 py-2">绑定分组</th>
                          <th className="px-3 py-2">脱敏掩码</th>
                          <th className="px-3 py-2">额度模式</th>
                          <th className="px-3 py-2">状态</th>
                          <th className="px-3 py-2">渠道化 / 验真</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {(liveData?.tokens ?? []).map((t, idx) => (
                          <tr key={String(t.id ?? idx)}>
                            <td className="px-3 py-2 font-semibold">{t.name}</td>
                            <td className="px-3 py-2">
                              <code>{t.group}</code>
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-500">{t.keyMasked}</td>
                            <td className="px-3 py-2">
                              {t.unlimitedQuota ? "无限额度" : `剩余 ¥${t.remainQuotaCny}`}
                            </td>
                            <td className="px-3 py-2">
                              {t.status === 1 ? (
                                <span className="font-semibold text-emerald-600">启用中</span>
                              ) : (
                                <span className="text-slate-400">状态 {t.status}</span>
                              )}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleCopyNewApiChannel(t.id, t.group)}
                                  className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300"
                                >
                                  <Copy className="h-3 w-3" /> 复制 New API 渠道 JSON
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleRunLiveProbe(
                                      probeModel || project.modelSlug || "gpt-6.3-astra",
                                      t.id != null ? String(t.id) : "",
                                      t.group || "default",
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                                >
                                  <Zap className="h-3 w-3" /> 用此 Key 实测
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div>
                <h4 className="mb-2 font-bold text-slate-800 dark:text-slate-200">
                  Stage 2.5 登录后实拍后台取证截图
                </h4>
                {(liveData?.screenshots?.length ?? 0) === 0 ? (
                  <div className="rounded-xl border border-slate-200 p-4 text-slate-500 dark:border-slate-800">
                    该站暂无本地归档截图，可直接点击上方「一键弹出已登录浏览器窗口」实时查看原站后台界面。
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {(liveData?.screenshots ?? []).map((s) => {
                      const k = `${s.runId}/${s.file}`;
                      const bUrl = shotUrls[k];
                      return (
                        <div
                          key={k}
                          className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950"
                        >
                          <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 text-[11.5px] font-semibold dark:border-slate-800">
                            <span>{s.label}</span>
                            <span className="font-mono text-[10.5px] text-slate-400">
                              {s.sizeKb} KB · {s.runId.slice(0, 20)}
                            </span>
                          </div>
                          {bUrl ? (
                            <a href={bUrl} target="_blank" rel="noreferrer" title="点击放大查看原图">
                              <img src={bUrl} alt={s.label} className="max-h-72 w-full object-contain bg-slate-900/5" />
                            </a>
                          ) : (
                            <div className="p-8 text-center text-slate-400">加载截图中...</div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 5: Automated Live Model Probe & Real Billing Verification */}
          {tab === "live_probe" && (
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 dark:border-emerald-900 dark:bg-emerald-950/30">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-bold text-emerald-950 dark:text-emerald-200">
                    ⚡ 自动化真调用验真（测 TTFT 首字 / 吞吐 TPS / 连续成功率 / 实际返回模型 / `/api/log/self` 实扣账单）
                  </h4>
                  <span className="text-[11px] text-emerald-700 dark:text-emerald-300">
                    无需人工翻模型广场 · 直接拿真实响应与上游扣费日志核对
                  </span>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      目标测试模型
                    </label>
                    <input
                      list="live-probe-models"
                      value={probeModel}
                      onChange={(e) => setProbeModel(e.target.value)}
                      placeholder="如 gpt-6.3-astra / claude-opus-5-5"
                      className="mt-1 w-56 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                    />
                    <datalist id="live-probe-models">
                      {(liveData?.matchedModels ?? []).map((m) => (
                        <option key={m.modelName} value={m.modelName} />
                      ))}
                      <option value="gpt-6.3-astra" />
                      <option value="gpt-6.2-astra" />
                      <option value="gpt-6-astra" />
                      <option value="claude-opus-5-5" />
                      <option value="claude-sonnet-5-5" />
                      <option value="claude-fable-5-2" />
                    </datalist>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      使用令牌（对应分组）
                    </label>
                    <select
                      value={probeTokenId}
                      onChange={(e) => {
                        setProbeTokenId(e.target.value);
                        const found = (liveData?.tokens ?? []).find((t) => String(t.id ?? "") === e.target.value);
                        if (found) setProbeGroup(found.group || "default");
                      }}
                      className="mt-1 w-56 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                    >
                      <option value="">自动匹配当前站有效 Key</option>
                      {(liveData?.tokens ?? []).map((t, i) => (
                        <option key={String(t.id ?? i)} value={String(t.id ?? "")}>
                          {t.name} ({t.group} · {t.keyMasked})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      连测次数
                    </label>
                    <select
                      value={probeRuns}
                      onChange={(e) => setProbeRuns(Number(e.target.value) || 3)}
                      className="mt-1 w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                    >
                      <option value={1}>1 次</option>
                      <option value={3}>3 次</option>
                      <option value={5}>5 次</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    disabled={probingModel || !probeModel.trim()}
                    onClick={() => void handleRunLiveProbe()}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    {probingModel ? "实测请求与对账中..." : "开始真调用验真"}
                  </button>
                </div>
              </div>

              {probeErr && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
                  {probeErr}
                </div>
              )}

              {probeResult && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                      <div className="text-[11px] text-slate-500">连续成功率</div>
                      <div className="mt-1 text-lg font-extrabold text-emerald-700 dark:text-emerald-300">
                        {probeResult.successRatePct ?? 0}% ({probeResult.successCount}/{probeResult.runsAttempted})
                      </div>
                      <div className="text-[10.5px] text-slate-500">
                        分组 <code>{probeResult.upstreamGroup}</code>
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                      <div className="text-[11px] text-slate-500">平均 TTFT 首字</div>
                      <div className="mt-1 text-lg font-extrabold text-slate-900 dark:text-white">
                        {probeResult.avgTtftMs != null ? `${probeResult.avgTtftMs} ms` : "—"}
                      </div>
                      <div className="text-[10.5px] text-slate-500">
                        总耗时 {probeResult.avgTotalMs != null ? `${probeResult.avgTotalMs} ms` : "—"}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                      <div className="text-[11px] text-slate-500">平均生成速度</div>
                      <div className="mt-1 text-lg font-extrabold text-slate-900 dark:text-white">
                        {probeResult.avgTps != null ? `${probeResult.avgTps} tok/s` : "—"}
                      </div>
                      <div className="text-[10.5px] text-slate-500">协议 {probeResult.protocol}</div>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                      <div className="text-[11px] text-slate-500">实际返回模型名</div>
                      <div className="mt-1 font-mono text-xs font-bold text-indigo-700 dark:text-indigo-300">
                        {(probeResult.returnedModels ?? []).join(", ") || "—"}
                      </div>
                      <div className="text-[10.5px] text-slate-500">核验是否套壳改名</div>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                      <div className="text-[11px] text-slate-500">实扣账单 (`/api/log/self`)</div>
                      <div className="mt-1 text-lg font-extrabold text-amber-700 dark:text-amber-300">
                        ¥{probeResult.billingCheck?.totalBilledCny ?? 0}
                      </div>
                      <div className="text-[10.5px] text-slate-500">
                        命中 {probeResult.billingCheck?.matchedLogCount ?? 0} 条 ·{" "}
                        {probeResult.billingCheck?.totalPromptTokens ?? 0}in /{" "}
                        {probeResult.billingCheck?.totalCompletionTokens ?? 0}out
                      </div>
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] text-slate-500 dark:bg-slate-950">
                        <tr>
                          <th className="px-3 py-2">#</th>
                          <th className="px-3 py-2">状态</th>
                          <th className="px-3 py-2">TTFT / 总耗时</th>
                          <th className="px-3 py-2">TPS</th>
                          <th className="px-3 py-2">返回模型</th>
                          <th className="px-3 py-2">Token (in/out)</th>
                          <th className="px-3 py-2">输出摘要 / 上游错误原文</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {(probeResult.attempts ?? []).map((a) => (
                          <tr key={a.index}>
                            <td className="px-3 py-2 font-mono">{a.index}</td>
                            <td className="px-3 py-2">
                              {a.ok ? (
                                <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-bold text-emerald-700">
                                  HTTP {a.httpStatus} ✓
                                </span>
                              ) : (
                                <span className="rounded bg-rose-100 px-1.5 py-0.5 font-bold text-rose-700">
                                  HTTP {a.httpStatus || "ERR"} ✗
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 font-mono">
                              {a.ttftMs != null ? `${a.ttftMs}ms` : "—"} / {a.totalMs}ms
                            </td>
                            <td className="px-3 py-2 font-mono">{a.tps != null ? `${a.tps}` : "—"}</td>
                            <td className="px-3 py-2 font-mono">{a.returnedModel || "—"}</td>
                            <td className="px-3 py-2 font-mono">
                              {a.promptTokens} / {a.completionTokens}
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                              {a.ok ? a.preview : a.error || "failed"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
