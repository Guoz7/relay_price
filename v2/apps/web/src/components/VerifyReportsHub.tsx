import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  Copy,
  FileCheck2,
  Info,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  VERIFY_PACKAGE_SPECS,
  VERIFY_TIER_SPECS,
  fmtSecZh,
  formatRelativeTime,
} from "@relay/shared";
import {
  fetchVerifyCommons,
  fetchVerifyReport,
  fetchVerifyTiers,
  publishVerifyToCommons,
  verifyReportSig,
  type VerifyCommonsEntry,
  type VerifyReportSignatureResponse,
  type VerifyReportV2,
} from "../lib/api";
import { appStore, type VaultEntry } from "../lib/store";
import {
  CHECK_DISPLAY_META,
  CHECK_STATUS_META,
  clearLocalVerifyReports,
  formatAuthoritativeLevel,
  formatFxDeviationPct,
  removeLocalVerifyReport,
  useLocalVerifyReports,
  VERDICT_META,
} from "../lib/verifyReports";

interface VerifyReportsHubProps {
  vault: VaultEntry[];
  onShowToast: (msg: string, ms?: number) => void;
}

type CommonsEntryWithOptionalReport = VerifyCommonsEntry & {
  report?: VerifyReportV2;
};

export function VerifyReportsHub({ vault, onShowToast }: VerifyReportsHubProps) {
  const qc = useQueryClient();
  const localReports = useLocalVerifyReports();

  // Filters for shared reuse commons
  const [filterDomain, setFilterDomain] = useState("");
  const [filterModel, setFilterModel] = useState("");
  const [filterGroup, setFilterGroup] = useState("");

  // Inline UI state
  const [expandedReportIds, setExpandedReportIds] = useState<Record<string, boolean>>({});
  const [sigStatusMap, setSigStatusMap] = useState<Record<string, VerifyReportSignatureResponse | { verifying: true }>>({});
  const [publishingMap, setPublishingMap] = useState<Record<string, boolean>>({});
  const [publishedIds, setPublishedIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // External JSON signature verifier box
  const [jsonVerifierOpen, setJsonVerifierOpen] = useState(false);
  const [externalJson, setExternalJson] = useState("");
  const [externalVerifyRes, setExternalVerifyRes] = useState<VerifyReportSignatureResponse | null>(null);
  const [externalVerifyErr, setExternalVerifyErr] = useState<string | null>(null);
  const [verifyingExternal, setVerifyingExternal] = useState(false);

  const tiersQ = useQuery({
    queryKey: ["verify-tiers"],
    queryFn: fetchVerifyTiers,
    staleTime: 300_000,
    retry: 1,
  });

  const commonsQ = useQuery({
    queryKey: ["verify-commons", filterDomain.trim().toLowerCase(), filterModel.trim(), filterGroup.trim()],
    queryFn: () =>
      fetchVerifyCommons({
        stationDomain: filterDomain.trim().toLowerCase() || undefined,
        model: filterModel.trim() || undefined,
        canonicalGroup: filterGroup.trim() || undefined,
        limit: 30,
      }),
    staleTime: 30_000,
    retry: 1,
  });

  const tiers = tiersQ.data?.tiers ?? VERIFY_TIER_SPECS;
  const packages = tiersQ.data?.packages ?? VERIFY_PACKAGE_SPECS;
  const tiersNotice =
    tiersQ.data?.notice ||
    "Phase 1 规则与本地签名报告可用 · 在线算力包购买于 Phase 2 接入，当前 L0–L3 均可自带 Key（BYOK）现场验真并生成 HMAC 签章报告。";

  const localByReportId = useMemo(() => {
    const map = new Map<string, VerifyReportV2>();
    for (const r of localReports) map.set(r.reportId, r);
    return map;
  }, [localReports]);

  const openTesterQuick = (domainHint?: string) => {
    const cleanHint = (domainHint || "").trim().toLowerCase();
    if (cleanHint && cleanHint.includes(".")) {
      const matched = vault.find((v) => v.domain === cleanHint);
      appStore.openKeyTester(cleanHint, matched?.name || cleanHint, matched?.baseUrl || `https://${cleanHint}`);
      return;
    }
    if (vault[0]) {
      appStore.openKeyTester(vault[0].domain, vault[0].name, vault[0].baseUrl || `https://${vault[0].domain}`);
      return;
    }
    if (localReports[0]) {
      const dom = localReports[0].stationDomain;
      appStore.openKeyTester(dom, dom, `https://${dom}`);
      return;
    }
    appStore.openKeyTester("api.example.com", "自定义测 Key 站点", "https://api.example.com");
  };

  const handleCopyJson = async (report: VerifyReportV2) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopiedId(report.reportId);
      setTimeout(() => setCopiedId((cur) => (cur === report.reportId ? null : cur)), 1800);
      onShowToast(`已复制 ${report.stationDomain} (${report.model}) 的签章报告 JSON`, 2600);
    } catch {
      onShowToast("浏览器未授予剪贴板权限，请手动复制", 3200);
    }
  };

  const handleVerifySignature = async (key: string, report: VerifyReportV2) => {
    setSigStatusMap((prev) => ({ ...prev, [key]: { verifying: true } }));
    try {
      const res = await verifyReportSig(report);
      setSigStatusMap((prev) => ({ ...prev, [key]: res }));
      onShowToast(res.verified ? `✓ 签章真实有效：${res.reason}` : `✕ 签章核验未通过：${res.reason}`, 3800);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "签名核验请求失败";
      setSigStatusMap((prev) => ({
        ...prev,
        [key]: { ok: false, verified: false, reason: msg },
      }));
      onShowToast(msg, 3800);
    }
  };

  const handleVerifyCommonsEntry = async (entry: CommonsEntryWithOptionalReport) => {
    const key = `commons:${entry.reportId}`;
    const localOrAttached = entry.report || localByReportId.get(entry.reportId);
    if (localOrAttached) {
      await handleVerifySignature(key, localOrAttached);
      return;
    }
    setSigStatusMap((prev) => ({ ...prev, [key]: { verifying: true } }));
    try {
      const detail = await fetchVerifyReport(entry.reportId);
      const res = await verifyReportSig(detail.report);
      setSigStatusMap((prev) => ({ ...prev, [key]: res }));
      onShowToast(res.verified ? `✓ 签章真实有效：${res.reason}` : `✕ 签章核验未通过：${res.reason}`, 3800);
    } catch {
      setSigStatusMap((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setJsonVerifierOpen(true);
      setExternalVerifyRes(null);
      setExternalVerifyErr(
        `公开复用池条目 ${entry.reportId} 暂无完整报告原文（平台入池预检：${
          entry.signatureValid ? "签章有效" : "签章异常"
        }）。若持有该报告完整 JSON，请粘贴至下方核验 HMAC 原文签名。`,
      );
      onShowToast("未拉取到完整报告原文，已打开外部签章 JSON 核验框", 3600);
    }
  };

  const handlePublishLocalReport = async (report: VerifyReportV2) => {
    if (publishingMap[report.reportId]) return;
    setPublishingMap((prev) => ({ ...prev, [report.reportId]: true }));
    try {
      const out = await publishVerifyToCommons(report);
      if (out.published) {
        setPublishedIds((prev) => ({ ...prev, [report.reportId]: true }));
        void qc.invalidateQueries({ queryKey: ["verify-commons"] });
        onShowToast(`已发布 ${report.stationDomain} · ${report.model} 到 24h 公共复用池`, 3500);
      } else {
        onShowToast(out.reason || out.message || "暂未满足公共复用池发布条件", 4000);
      }
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : "发布到公共复用池失败", 4000);
    } finally {
      setPublishingMap((prev) => ({ ...prev, [report.reportId]: false }));
    }
  };

  const handleVerifyExternalJson = async (e: React.FormEvent) => {
    e.preventDefault();
    setExternalVerifyErr(null);
    setExternalVerifyRes(null);
    const trimmed = externalJson.trim();
    if (!trimmed) {
      setExternalVerifyErr("请先粘贴完整的 VerifyReportV2 签章报告 JSON");
      return;
    }
    let parsed: VerifyReportV2;
    try {
      const raw = JSON.parse(trimmed) as VerifyReportV2;
      if (!raw || typeof raw !== "object" || typeof raw.reportId !== "string" || !raw.signature) {
        setExternalVerifyErr("JSON 缺少 reportId 或 signature 字段，不是有效的签章报告");
        return;
      }
      parsed = raw;
    } catch {
      setExternalVerifyErr("JSON 格式解析失败，请确认粘贴内容完整");
      return;
    }
    setVerifyingExternal(true);
    try {
      const out = await verifyReportSig(parsed);
      setExternalVerifyRes(out);
    } catch (err) {
      setExternalVerifyErr(err instanceof Error ? err.message : "签名校验请求失败");
    } finally {
      setVerifyingExternal(false);
    }
  };

  const commonsEntries = (commonsQ.data?.entries ?? []) as CommonsEntryWithOptionalReport[];
  const commonsFreshHit = (commonsQ.data?.freshHit ?? null) as CommonsEntryWithOptionalReport | null;

  return (
    <div className="space-y-6">
      {/* Top Phase Notice & Quick Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200/85 bg-gradient-to-r from-indigo-50/75 via-white to-blue-50/70 px-5 py-4 shadow-2xs dark:border-indigo-900/70 dark:from-indigo-950/35 dark:via-slate-900 dark:to-blue-950/25">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
              <Sparkles className="h-3 w-3" />
              Phase 1 规则与本地签名报告可用 · 在线算力包购买于 Phase 2 接入
            </span>
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300">
              开源分级验真 · HMAC 防篡改签章
            </span>
          </div>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">{tiersNotice}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setJsonVerifierOpen((o) => !o)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <FileCheck2 className="h-3.5 w-3.5 text-indigo-600" />
            {jsonVerifierOpen ? "收起 JSON 验签" : "验真外部报告 JSON"}
          </button>
          <button
            type="button"
            onClick={() => openTesterQuick()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-blue-700"
          >
            <ShieldCheck className="h-3.5 w-3.5" /> 立即测 Key ↗
          </button>
        </div>
      </div>

      {/* Collapsible External Signed Report JSON Verifier */}
      {jsonVerifierOpen && (
        <section className="rounded-2xl border border-indigo-200/90 bg-white p-5 shadow-xs dark:border-indigo-900/70 dark:bg-slate-900">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <FileCheck2 className="h-4 w-4 text-indigo-600" />
                外部签章报告真实性核验（HMAC-SHA256）
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                粘贴任意来源的脱敏 <code className="font-mono">VerifyReportV2</code> JSON，校验平台服务端签名是否被篡改。
              </p>
            </div>
          </div>
          <form onSubmit={handleVerifyExternalJson} className="mt-3 space-y-2.5">
            <textarea
              rows={5}
              value={externalJson}
              onChange={(e) => setExternalJson(e.target.value)}
              placeholder='{"reportId":"...","schemaVersion":"2.0",...}'
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11.5px] focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="submit"
                disabled={verifyingExternal}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-60"
              >
                {verifyingExternal ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileCheck2 className="h-3.5 w-3.5" />}
                验证签名真实性
              </button>
              {externalVerifyErr && <span className="text-xs font-semibold text-amber-700 dark:text-amber-300">{externalVerifyErr}</span>}
              {externalVerifyRes && (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold ${
                    externalVerifyRes.verified
                      ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300"
                      : "bg-rose-50 text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300"
                  }`}
                >
                  {externalVerifyRes.verified ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                  {externalVerifyRes.verified ? "签名真实有效" : "签名校验失败"} · {externalVerifyRes.reason}
                </span>
              )}
            </div>
          </form>
        </section>
      )}

      {/* SECTION A: Local Signed VerifyReportV2 Archive (rp.verify.reports.v2) */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-5 sm:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[16px] font-semibold text-slate-900 dark:text-white">
              <ShieldCheck className="h-5 w-5 text-blue-600" />
              本机已签章验真报告库（{localReports.length}/30）
            </h2>
            <p className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">
              存储于本机浏览器 <code className="font-mono">rp.verify.reports.v2</code>（仅含脱敏测试结果与平台 HMAC 签章，绝不含任何 API Key 或凭证）。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {localReports.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  clearLocalVerifyReports();
                  onShowToast("已清空本机签章验真报告归档", 2800);
                }}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              >
                <Trash2 className="h-3.5 w-3.5" /> 清空归档
              </button>
            )}
            <button
              type="button"
              onClick={() => openTesterQuick()}
              className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 dark:bg-blue-600"
            >
              <KeyRound className="h-3.5 w-3.5" /> 立即测 Key ↗
            </button>
          </div>
        </div>

        {localReports.length === 0 ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 p-5 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950/40">
            <div>
              <div className="font-bold text-slate-800 dark:text-slate-100">暂无本机分级验真报告</div>
              <p className="mt-1">
                在任意站点点击「测 Key」运行 L0–L3 开源分级验真后，脱敏签章报告会自动归档至此（最多保留 30 份）。
              </p>
            </div>
            <button
              type="button"
              onClick={() => openTesterQuick()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 font-bold text-white hover:bg-blue-700"
            >
              <ShieldCheck className="h-3.5 w-3.5" /> 立即测 Key ↗
            </button>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3.5 lg:grid-cols-2">
            {localReports.map((report) => {
              const vm = VERDICT_META[report.finalVerdict];
              const localSigKey = `local:${report.reportId}`;
              const sigState = sigStatusMap[localSigKey];
              const isExpanded = Boolean(expandedReportIds[report.reportId]);
              const isPublished = Boolean(report.isPublicPool || publishedIds[report.reportId]);
              const isPublishing = Boolean(publishingMap[report.reportId]);

              return (
                <div
                  key={report.reportId}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/65 p-4 text-xs dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div className="space-y-2.5">
                    {/* Top row */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-mono text-sm font-extrabold text-slate-900 dark:text-white">
                            {report.stationDomain}
                          </span>
                          <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${vm.badgeCls}`}>
                            {vm.shortLabel}
                          </span>
                          <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-slate-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700">
                            {report.tier}
                          </span>
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                            {formatAuthoritativeLevel(report.authoritativeLevel, report.testMode)}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500">
                          <span>{report.model}</span>
                          {report.canonicalModel !== report.model && (
                            <span className="text-slate-400">({report.canonicalModel})</span>
                          )}
                          <span>· 分组 {report.canonicalGroup}</span>
                          <span>· {report.protocol}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          removeLocalVerifyReport(report.reportId);
                          onShowToast(`已移除报告 ${report.reportId}`, 2400);
                        }}
                        title="从本机归档移除"
                        aria-label="移除本机报告"
                        className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {report.nonCompensatoryFailReason && (
                      <div className="flex items-start gap-1.5 rounded-lg border border-rose-200 bg-rose-50/80 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/45 dark:text-rose-300">
                        <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{report.nonCompensatoryFailReason}</span>
                      </div>
                    )}

                    {/* Score & telemetry metrics */}
                    <div className="grid grid-cols-4 gap-1.5 rounded-lg border border-slate-200/80 bg-white p-2 font-mono text-[11px] tnum dark:border-slate-800 dark:bg-slate-900">
                      <div>
                        <div className="font-sans text-[10px] text-slate-400">真实度</div>
                        <div className="font-bold text-slate-900 dark:text-white">{report.authScore}</div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-slate-400">智商遵循</div>
                        <div className="font-bold text-slate-900 dark:text-white">{report.iqScore}</div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-slate-400">TTFT / TPS</div>
                        <div className="font-bold text-slate-900 dark:text-white">
                          {report.ttftP50Ms != null ? `${report.ttftP50Ms}ms` : "—"}
                          {report.tpsMedian != null ? ` · ${report.tpsMedian}` : ""}
                        </div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-slate-400">汇率对账</div>
                        <div className="font-bold text-slate-900 dark:text-white">
                          {report.actualFxCny != null ? `¥${report.actualFxCny.toFixed(2)}` : "未测"}
                          {report.billingDeviationPct != null ? ` (${formatFxDeviationPct(report.billingDeviationPct)})` : ""}
                        </div>
                      </div>
                    </div>

                    {/* Seal & provenance */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/80 px-2.5 py-1.5 font-mono text-[10.5px] text-slate-500 dark:bg-slate-900/70">
                      <span className="truncate">
                        Seed #{report.promptSeed} · {report.signature.alg}:{report.signature.sigPrefix}
                      </span>
                      <span>{formatRelativeTime(report.testedAt) || report.testedAt.slice(0, 16)}</span>
                    </div>

                    {/* Inline signature verification feedback */}
                    {sigState && !("verifying" in sigState) && (
                      <div
                        className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold ${
                          sigState.verified
                            ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300"
                            : "bg-rose-50 text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/50 dark:text-rose-300"
                        }`}
                      >
                        {sigState.verified ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <XCircle className="h-3.5 w-3.5 shrink-0" />}
                        <span className="truncate">
                          {sigState.verified ? "签名真实有效" : "签名未通过"} · {sigState.reason}
                        </span>
                      </div>
                    )}

                    {/* Expandable check receipts */}
                    {isExpanded && (
                      <div className="space-y-1.5 rounded-lg border border-slate-200/80 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900">
                        {report.checks.map((chk) => {
                          const meta = CHECK_DISPLAY_META[chk.id];
                          const st = CHECK_STATUS_META[chk.status];
                          return (
                            <div
                              key={chk.id}
                              className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-1.5 last:border-b-0 last:pb-0 dark:border-slate-800"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-bold text-slate-800 dark:text-slate-100">
                                    {meta?.title || chk.title}
                                  </span>
                                  <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${st.badgeCls}`}>
                                    {st.label}
                                  </span>
                                  {chk.id === "thinking" && chk.negativeCheckPassed != null && (
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                        chk.negativeCheckPassed
                                          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                          : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                      }`}
                                    >
                                      {chk.negativeCheckPassed ? "篡改负测通过" : "篡改负测失效"}
                                    </span>
                                  )}
                                </div>
                                <p className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">{chk.detail}</p>
                              </div>
                              <span className="shrink-0 font-mono text-[10.5px] text-slate-500 tnum">
                                {chk.score != null ? `${chk.score}/${chk.maxScore}` : "—"} · {fmtSecZh(chk.elapsedMs) || `${chk.elapsedMs}ms`}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Card Footer Actions */}
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-200/80 pt-2.5 dark:border-slate-800">
                    <button
                      type="button"
                      disabled={Boolean(sigState && "verifying" in sigState)}
                      onClick={() => void handleVerifySignature(localSigKey, report)}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 disabled:opacity-60 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-300"
                    >
                      {sigState && "verifying" in sigState ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <FileCheck2 className="h-3 w-3" />
                      )}
                      验证签名真实性
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyJson(report)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      {copiedId === report.reportId ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                      复制 JSON
                    </button>
                    <button
                      type="button"
                      disabled={isPublishing || isPublished}
                      onClick={() => void handlePublishLocalReport(report)}
                      className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold ${
                        isPublished
                          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      }`}
                    >
                      {isPublishing ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : isPublished ? (
                        <CheckCircle2 className="h-3 w-3" />
                      ) : (
                        <Share2 className="h-3 w-3" />
                      )}
                      {isPublished ? "已入池" : "发布复用池"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedReportIds((prev) => ({
                          ...prev,
                          [report.reportId]: !prev[report.reportId],
                        }))
                      }
                      className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    >
                      明细 ({report.checks.length})
                      {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => openTesterQuick(report.stationDomain)}
                      className="ml-auto inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700"
                    >
                      立即测 Key ↗
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* SECTION B: Live 24h Shared Reuse Commons Pool */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-5 sm:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[16px] font-semibold text-slate-900 dark:text-white">
              <Sparkles className="h-5 w-5 text-indigo-600" />
              24h 开源共享复用池（避免重复试错开号与起充）
            </h2>
            <p className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">
              按站点域名、模型与分组检索近 24h 脱敏验真记录，透明标明 Level A 盲测 / Level B 自测参考与风险边界。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void commonsQ.refetch()}
            disabled={commonsQ.isFetching}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${commonsQ.isFetching ? "animate-spin" : ""}`} />
            刷新复用池
          </button>
        </div>

        {/* Filters */}
        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={filterDomain}
              onChange={(e) => setFilterDomain(e.target.value)}
              placeholder="按站点域名筛选（如 api.example.com）"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-8 pr-3 font-mono text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <input
            type="text"
            value={filterModel}
            onChange={(e) => setFilterModel(e.target.value)}
            placeholder="按模型筛选（如 claude-sonnet-5-5）"
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
          />
          <input
            type="text"
            value={filterGroup}
            onChange={(e) => setFilterGroup(e.target.value)}
            placeholder="分组过滤（选填，如 default）"
            className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        {commonsFreshHit && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 text-xs dark:border-indigo-900/70 dark:bg-indigo-950/35">
            <span className="font-semibold text-indigo-900 dark:text-indigo-200">
              当前筛选命中 24h 最新复用报告：<strong>{commonsFreshHit.stationDomain}</strong> · {commonsFreshHit.canonicalModel} (
              {commonsFreshHit.finalVerdict} · 复用 {commonsFreshHit.reuseCount} 次)
            </span>
            <button
              type="button"
              onClick={() => openTesterQuick(commonsFreshHit.stationDomain)}
              className="font-bold text-indigo-700 hover:underline dark:text-indigo-300"
            >
              用我的 Key 复测该站 ↗
            </button>
          </div>
        )}

        {commonsQ.isLoading ? (
          <div className="mt-4 flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" /> 正在拉取公共复用池记录…
          </div>
        ) : commonsQ.isError ? (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/35 dark:text-amber-300">
            公共复用池暂未响应（{commonsQ.error instanceof Error ? commonsQ.error.message : "网络或接口未就绪"}），可先使用上方本机验真报告或直接测 Key。
          </div>
        ) : commonsEntries.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-6 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950/40">
            暂无匹配当前筛选条件的 24h 共享复用记录。你可以在测 Key 时勾选「授权脱敏结果入公共复用池」成为首测共摊者。
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3.5 lg:grid-cols-2">
            {commonsEntries.map((entry) => {
              const vm = VERDICT_META[entry.finalVerdict];
              const sigKey = `commons:${entry.reportId}`;
              const sigState = sigStatusMap[sigKey];

              return (
                <div
                  key={`${entry.poolKey}:${entry.reportId}`}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-xs dark:border-slate-800 dark:bg-slate-950/55"
                >
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-mono text-sm font-extrabold text-slate-900 dark:text-white">
                            {entry.stationDomain}
                          </span>
                          <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${vm.badgeCls}`}>
                            {vm.shortLabel}
                          </span>
                          <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-slate-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700">
                            {entry.tier}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500">
                          <span>{entry.canonicalModel}</span>
                          <span>· 分组 {entry.canonicalGroup}</span>
                          <span>· {entry.protocol}</span>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span className="rounded bg-indigo-50 px-2 py-0.5 text-[10.5px] font-bold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                          {formatAuthoritativeLevel(entry.authoritativeLevel, entry.testMode)}
                        </span>
                        <span className="text-[10.5px] text-slate-400">已复用 {entry.reuseCount} 次</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-4 gap-1.5 rounded-lg border border-slate-200/80 bg-white p-2 font-mono text-[11px] tnum dark:border-slate-800 dark:bg-slate-900">
                      <div>
                        <div className="font-sans text-[10px] text-slate-400">真实度</div>
                        <div className="font-bold text-slate-900 dark:text-white">{entry.authScore}</div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-slate-400">智商遵循</div>
                        <div className="font-bold text-slate-900 dark:text-white">{entry.iqScore}</div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-slate-400">TTFT / TPS</div>
                        <div className="font-bold text-slate-900 dark:text-white">
                          {entry.ttftP50Ms != null ? `${entry.ttftP50Ms}ms` : "—"}
                          {entry.tpsMedian != null ? ` · ${entry.tpsMedian}` : ""}
                        </div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-slate-400">实测汇率</div>
                        <div className="font-bold text-slate-900 dark:text-white">
                          {entry.actualFxCny != null ? `¥${entry.actualFxCny.toFixed(2)}` : "—"}
                        </div>
                      </div>
                    </div>

                    {entry.riskBoundaryNote && (
                      <div className="flex items-start gap-1.5 rounded-lg border border-amber-200/80 bg-amber-50/75 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                        <span>{entry.riskBoundaryNote}</span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10.5px] text-slate-400">
                      <span>
                        Seed #{entry.promptSeed} · 预检：{entry.signatureValid ? "签章有效" : "签章异常"}
                      </span>
                      <span>{formatRelativeTime(entry.testedAt) || entry.testedAt.slice(0, 16)}</span>
                    </div>

                    {sigState && !("verifying" in sigState) && (
                      <div
                        className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold ${
                          sigState.verified
                            ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300"
                            : "bg-rose-50 text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/50 dark:text-rose-300"
                        }`}
                      >
                        {sigState.verified ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <XCircle className="h-3.5 w-3.5 shrink-0" />}
                        <span className="truncate">
                          {sigState.verified ? "签名真实有效" : "签名未通过"} · {sigState.reason}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200/80 pt-2.5 dark:border-slate-800">
                    <button
                      type="button"
                      disabled={Boolean(sigState && "verifying" in sigState)}
                      onClick={() => void handleVerifyCommonsEntry(entry)}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 disabled:opacity-60 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-300"
                    >
                      {sigState && "verifying" in sigState ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <FileCheck2 className="h-3 w-3" />
                      )}
                      验证签名真实性
                    </button>
                    <button
                      type="button"
                      onClick={() => openTesterQuick(entry.stationDomain)}
                      className="ml-auto inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700"
                    >
                      立即测 Key ↗
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* SECTION C: L0–L4 Tier Matrix & 4 Test Compute Packages */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-5 sm:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-[16px] font-semibold text-slate-900 dark:text-white">
              <Layers className="h-5 w-5 text-blue-600" />
              L0–L4 开源分级验真指标对照表
            </h2>
            <p className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">
              严格非补偿硬门禁：任一防伪核心项失效即降级裁决，绝不用高响应速度掩盖模型偷换或吞工具。
            </p>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-[11px] font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {tiersQ.data?.phase || "phase1_live"} · BYOK 现场免费跑 L0–L3
          </span>
        </div>

        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold">层级</th>
                <th className="px-3.5 py-2.5 font-semibold">探测范围与基准栈</th>
                <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">预计耗时</th>
                <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">BYOK / 托管 / 复用参考价</th>
                <th className="px-3.5 py-2.5 font-semibold">开放状态</th>
                <th className="px-3.5 py-2.5 font-semibold text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
              {tiers.map((t) => (
                <tr key={t.id} className="align-top">
                  <td className="px-3.5 py-3">
                    <div className="font-bold text-slate-900 dark:text-white">{t.name}</div>
                    <div className="mt-1 font-mono text-[10.5px] text-slate-400">{t.checks.length} 项门禁</div>
                  </td>
                  <td className="px-3.5 py-3">
                    <p className="leading-relaxed">{t.tagline}</p>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {t.benchmarkStack.map((b) => (
                        <span
                          key={b}
                          className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                        >
                          {b}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-3.5 py-3 font-mono whitespace-nowrap tnum">{t.etaText}</td>
                  <td className="px-3.5 py-3 font-mono whitespace-nowrap tnum">
                    <div>BYOK：¥{t.estimatedByokCostCny}</div>
                    <div className="text-[11px] text-slate-500">
                      托管 ¥{t.estimatedHostedPriceCny} · 复用 ¥{t.commonsReusePriceCny}
                    </div>
                  </td>
                  <td className="px-3.5 py-3">
                    {t.availableNow ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" /> {t.accessLabel}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                        <Lock className="h-3 w-3" /> {t.accessLabel}
                      </span>
                    )}
                  </td>
                  <td className="px-3.5 py-3 text-right whitespace-nowrap">
                    {t.availableNow ? (
                      <button
                        type="button"
                        onClick={() => openTesterQuick()}
                        className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-700"
                      >
                        立即测 Key ↗
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-400 dark:border-slate-700 dark:bg-slate-900">
                        <Lock className="h-3 w-3" /> Phase 2 开放
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* 4 Test Compute Packages & Reuse Subsidy / Self-Op Balance Offset Rules */}
        <div className="mt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-2 text-[15px] font-semibold text-slate-900 dark:text-white">
                <Coins className="h-4.5 w-4.5 text-amber-600" />
                4 档测试算力包 · 复用调阅折让、首测共摊补贴与预付算力余额折算规则
              </h3>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                坚持四条铁律：L0/L1 与 BYOK 现场验真免费开放；算力包仅覆盖托管盲测账号垫付与高频复用调度成本，Phase 2 接入计费。
              </p>
            </div>
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300">
              Phase 1 规则预览 · Phase 2 接入计费
            </span>
          </div>

          <div className="mt-3.5 grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
            {packages.map((pkg) => {
              const isPreviewLive = pkg.phaseStatus === "live_preview";
              return (
                <div
                  key={pkg.id}
                  className={`flex flex-col justify-between rounded-xl border p-4 text-xs ${
                    isPreviewLive
                      ? "border-emerald-200 bg-emerald-50/45 dark:border-emerald-900/70 dark:bg-emerald-950/20"
                      : "border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/55"
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-bold text-slate-900 dark:text-white">{pkg.name}</div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          isPreviewLive
                            ? "bg-emerald-600 text-white"
                            : "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        {isPreviewLive ? "Phase 1 已开放" : "Phase 2 接入计费"}
                      </span>
                    </div>

                    <div className="flex items-baseline gap-2 tnum">
                      <span className="font-mono text-xl font-extrabold text-slate-900 dark:text-white">
                        ¥{pkg.monthlyPriceCny}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {pkg.includedCreditsCny > 0 ? `含 ¥${pkg.includedCreditsCny} 测试算力额度` : "无前置费用"}
                      </span>
                    </div>

                    <div className="space-y-1 rounded-lg border border-slate-200/80 bg-white p-2.5 text-[11px] dark:border-slate-800 dark:bg-slate-900">
                      <div>
                        <span className="font-semibold text-slate-500">复用调阅折让：</span>
                        <span className="text-slate-800 dark:text-slate-200">{pkg.reusePullDiscountText}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">首测共摊补贴</span>
                        <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">
                          {pkg.firstTestShareSubsidyPct}%
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">预付算力余额折算</span>
                        <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">
                          {pkg.selfOpOffsetRatio > 0 ? `1:${pkg.selfOpOffsetRatio}` : "—"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">最高报告层级</span>
                        <span className="font-mono font-bold uppercase text-slate-800 dark:text-slate-200">
                          {pkg.maxReportTier}
                        </span>
                      </div>
                    </div>

                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      <strong className="text-slate-700 dark:text-slate-200">巡检机制：</strong>
                      {pkg.sentinelRule}
                    </div>

                    <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                      {pkg.highlights.map((h) => (
                        <li key={h} className="flex items-start gap-1.5">
                          <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-emerald-600" />
                          <span>{h}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-3 border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => openTesterQuick()}
                      className={`inline-flex w-full items-center justify-center gap-1 rounded-lg py-1.5 text-[11.5px] font-bold transition-colors ${
                        isPreviewLive
                          ? "bg-blue-600 text-white hover:bg-blue-700"
                          : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      }`}
                    >
                      {isPreviewLive ? "立即测 Key ↗" : "先用 BYOK 免费测 Key ↗"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
