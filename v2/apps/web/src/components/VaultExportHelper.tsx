import { useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileJson,
  Lock,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { useAppStore, type VaultEntry, type VaultKeyItem } from "../lib/store";

export interface ProbeTargetRoute {
  model: string;
  canonical: string;
  protocol: "openai" | "anthropic";
  api_key?: string;
  group?: string;
}

export interface ProbeTargetSite {
  domain: string;
  base_url: string;
  api_key: string;
  enabled: boolean;
  daily_call_cap: number;
  routes: ProbeTargetRoute[];
}

export interface ProbeTargetsExport {
  daily_call_cap: number;
  targets: ProbeTargetSite[];
}

interface VerifiedKeyRoute {
  apiKey: string;
  model: string;
  protocol: "openai" | "anthropic";
  group?: string;
  testedAt: string;
}

interface StationExportSummary {
  entry: VaultEntry;
  domain: string;
  eligible: boolean;
  ineligibleReason: string;
  verifiedCount: number;
  protocols: Array<"openai" | "anthropic">;
  lastTestedAt: string | null;
}

const DEFAULT_GLOBAL_CAP = 120;
const DEFAULT_PER_SITE_CAP = 24;

function clampPositiveInt(raw: number | undefined, fallback: number, max = 100000): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  const n = Math.floor(raw);
  if (n < 1) return 1;
  return Math.min(max, n);
}

function isOpaqueOrMaskedValue(raw: string): boolean {
  const s = raw.trim().toLowerCase();
  return !s || s.includes("*") || s.startsWith("rp_") || /\brp_/.test(s);
}

function isValidDomainForProbe(rawDomain: string): boolean {
  const dom = rawDomain.trim().toLowerCase();
  if (!dom || !dom.includes(".") || /\s/.test(dom)) return false;
  if (isOpaqueOrMaskedValue(dom)) return false;
  return /^[a-z0-9.-]+$/.test(dom) && !dom.startsWith(".") && !dom.endsWith(".");
}

function isValidBaseUrlForProbe(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || isOpaqueOrMaskedValue(trimmed) || /\s/.test(trimmed)) return false;
  try {
    const u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return isValidDomainForProbe(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Normalizes a relay base URL into the exact format expected by `tools/probes.py`:
 * trims whitespace & trailing slashes, strips `/chat/completions` or `/messages` suffixes,
 * and ensures a `/v1` suffix for BOTH `openai` and `anthropic` protocols.
 */
export function normalizeProbeBaseUrl(rawUrl: string): string {
  let s = (rawUrl || "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) {
    s = `https://${s}`;
  }
  s = s.replace(/[?#].*$/, "");
  s = s.replace(/\/+$/, "");
  s = s.replace(/\/(?:chat\/completions|messages)$/i, "");
  s = s.replace(/\/+$/, "");
  if (/\/v1$/i.test(s)) {
    return s.replace(/\/v1$/i, "/v1");
  }
  return `${s}/v1`;
}

function collectVerifiedKeys(entry: VaultEntry): VerifiedKeyRoute[] {
  const out: VerifiedKeyRoute[] = [];
  const rawKeys: VaultKeyItem[] = Array.isArray(entry.keys) ? entry.keys : [];
  for (const k of rawKeys) {
    const keyStr = (k.apiKey || "").trim();
    if (!keyStr || k.lastTest?.ok !== true) continue;
    const model = (k.lastTest.model || k.model || entry.model || "claude-sonnet-5-5").trim();
    if (!model) continue;
    const protocol: "openai" | "anthropic" =
      k.protocol === "anthropic"
        ? "anthropic"
        : k.protocol === "openai"
          ? "openai"
          : entry.protocol === "anthropic"
            ? "anthropic"
            : "openai";
    out.push({
      apiKey: keyStr,
      model,
      protocol,
      group: k.groupName?.trim() || undefined,
      testedAt: k.lastTest.testedAt || "",
    });
  }

  if (out.length === 0) {
    const topKey = (entry.apiKey || "").trim();
    const explicitlyFailedTop = rawKeys.some(
      (k) => (k.apiKey || "").trim() === topKey && k.lastTest?.ok === false,
    );
    if (topKey && !explicitlyFailedTop && entry.lastTest?.ok === true) {
      const model = (entry.lastTest.model || entry.model || "claude-sonnet-5-5").trim();
      if (model) {
        out.push({
          apiKey: topKey,
          model,
          protocol: entry.protocol === "anthropic" ? "anthropic" : "openai",
          testedAt: entry.lastTest.testedAt || "",
        });
      }
    }
  }

  return out;
}

/**
 * Pure local builder producing the exact `tools/probes.py` target JSON schema from
 * already-decrypted in-memory Vault entries. Zero network calls.
 */
export function buildProbeTargetsJson(
  entries: VaultEntry[],
  opts?: { globalCap?: number; perSiteCap?: number },
): ProbeTargetsExport {
  const globalCap = clampPositiveInt(opts?.globalCap, DEFAULT_GLOBAL_CAP);
  const perSiteCap = clampPositiveInt(opts?.perSiteCap, DEFAULT_PER_SITE_CAP);
  const targets: ProbeTargetSite[] = [];
  const seenDomains = new Set<string>();

  for (const entry of entries) {
    if (!entry) continue;
    const domain = (entry.domain || "").trim().toLowerCase();
    if (!isValidDomainForProbe(domain) || seenDomains.has(domain)) continue;

    const rawBase = (entry.baseUrl || "").trim() || `https://${domain}`;
    if (!isValidBaseUrlForProbe(rawBase)) continue;
    const baseUrl = normalizeProbeBaseUrl(rawBase);
    if (!baseUrl) continue;

    const verifiedKeys = collectVerifiedKeys(entry);
    if (verifiedKeys.length === 0) continue;

    const primaryKey = verifiedKeys[0]!.apiKey;
    const routes: ProbeTargetRoute[] = [];
    const seenRouteKeys = new Set<string>();

    for (const item of verifiedKeys) {
      const dedupeKey = `${item.model.toLowerCase()}::${item.protocol}`;
      if (seenRouteKeys.has(dedupeKey)) continue;
      seenRouteKeys.add(dedupeKey);

      const route: ProbeTargetRoute = {
        model: item.model,
        canonical: item.model,
        protocol: item.protocol,
      };
      if (item.apiKey !== primaryKey) {
        route.api_key = item.apiKey;
      }
      if (item.group) {
        route.group = item.group;
      }
      routes.push(route);
    }

    if (routes.length === 0) continue;
    seenDomains.add(domain);
    targets.push({
      domain,
      base_url: baseUrl,
      api_key: primaryKey,
      enabled: true,
      daily_call_cap: perSiteCap,
      routes,
    });
  }

  return {
    daily_call_cap: globalCap,
    targets,
  };
}

function maskProbeApiKey(rawKey: string): string {
  const s = (rawKey || "").trim();
  if (s.length <= 4) return "sk-***";
  return `sk-***${s.slice(-4)}`;
}

/**
 * Returns a pretty-printed JSON preview with every `api_key` masked as `sk-***xxxx`.
 */
export function redactProbeTargetsPreview(doc: ProbeTargetsExport): string {
  const redacted: ProbeTargetsExport = {
    daily_call_cap: doc.daily_call_cap,
    targets: doc.targets.map((t) => ({
      ...t,
      api_key: maskProbeApiKey(t.api_key),
      routes: t.routes.map((r) =>
        r.api_key !== undefined ? { ...r, api_key: maskProbeApiKey(r.api_key) } : { ...r },
      ),
    })),
  };
  return JSON.stringify(redacted, null, 2);
}

function formatTestedTime(iso: string | null): string {
  if (!iso) return "尚未测通";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "已测通";
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  return `${Math.round(diffHr / 24)} 天前`;
}

function copyViaTextareaFallback(text: string): boolean {
  if (typeof document === "undefined") return false;
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "true");
  ta.style.position = "fixed";
  ta.style.top = "-9999px";
  ta.style.left = "-9999px";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  try {
    ta.focus();
    ta.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(ta);
  }
}

export function VaultExportHelper() {
  const { vault } = useAppStore();
  const [expanded, setExpanded] = useState(false);
  const [globalCap, setGlobalCap] = useState<number>(DEFAULT_GLOBAL_CAP);
  const [perSiteCap, setPerSiteCap] = useState<number>(DEFAULT_PER_SITE_CAP);
  // Track explicitly unchecked verified domains so newly verified stations auto-select by default
  const [deselected, setDeselected] = useState<Record<string, boolean>>({});
  const [copyToast, setCopyToast] = useState<string | null>(null);
  const [downloadedFlash, setDownloadedFlash] = useState(false);

  const stationSummaries = useMemo<StationExportSummary[]>(() => {
    return vault.map((entry) => {
      const domain = (entry.domain || "").trim().toLowerCase();
      const rawBase = (entry.baseUrl || "").trim() || (domain ? `https://${domain}` : "");
      const validAddr = isValidDomainForProbe(domain) && isValidBaseUrlForProbe(rawBase);
      const verified = collectVerifiedKeys(entry);
      const uniqueModels = new Set(verified.map((k) => `${k.model.toLowerCase()}::${k.protocol}`));
      const protocols = Array.from(new Set(verified.map((k) => k.protocol)));
      if (protocols.length === 0) {
        protocols.push(entry.protocol === "anthropic" ? "anthropic" : "openai");
      }

      let lastTestedAt: string | null = null;
      let bestTs = 0;
      for (const k of verified) {
        const ts = Date.parse(k.testedAt || "");
        if (Number.isFinite(ts) && ts > bestTs) {
          bestTs = ts;
          lastTestedAt = k.testedAt;
        }
      }
      if (!lastTestedAt && entry.lastTest?.testedAt) {
        lastTestedAt = entry.lastTest.testedAt;
      }

      const eligible = validAddr && verified.length > 0;
      const ineligibleReason = !validAddr ? "地址未解锁或无效" : "需先测通 Key";

      return {
        entry,
        domain: domain || entry.name || "未知站点",
        eligible,
        ineligibleReason,
        verifiedCount: uniqueModels.size,
        protocols,
        lastTestedAt,
      };
    });
  }, [vault]);

  const verifiedStations = useMemo(
    () => stationSummaries.filter((s) => s.eligible),
    [stationSummaries],
  );

  const selectedEntries = useMemo(
    () =>
      verifiedStations
        .filter((s) => !deselected[s.domain])
        .map((s) => s.entry),
    [verifiedStations, deselected],
  );

  const exportDoc = useMemo(
    () => buildProbeTargetsJson(selectedEntries, { globalCap, perSiteCap }),
    [selectedEntries, globalCap, perSiteCap],
  );

  const redactedPreview = useMemo(
    () => redactProbeTargetsPreview(exportDoc),
    [exportDoc],
  );

  const toggleDomain = (domain: string) => {
    setDeselected((prev) => ({ ...prev, [domain]: !prev[domain] }));
  };

  const selectAllVerified = () => setDeselected({});

  const clearAllVerified = () => {
    const next: Record<string, boolean> = {};
    for (const s of verifiedStations) next[s.domain] = true;
    setDeselected(next);
  };

  const handleCopyJson = async () => {
    if (exportDoc.targets.length === 0) return;
    const rawJson = JSON.stringify(exportDoc, null, 2);
    let ok = false;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(rawJson);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      ok = copyViaTextareaFallback(rawJson);
    }
    const msg = ok
      ? `已复制 ${exportDoc.targets.length} 站完整探针 JSON，可直接粘贴到 GitHub Secret PROBE_TARGETS_JSON`
      : "浏览器限制自动复制，请点右侧「下载 probe-targets.local.json」";
    setCopyToast(msg);
    setTimeout(() => setCopyToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const handleDownloadJson = () => {
    if (exportDoc.targets.length === 0) return;
    const rawJson = JSON.stringify(exportDoc, null, 2) + "\n";
    const blob = new Blob([rawJson], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = "probe-targets.local.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setDownloadedFlash(true);
      setTimeout(() => setDownloadedFlash(false), 2600);
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200/85 bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.03)] sm:p-5 dark:border-slate-800 dark:bg-slate-900">
      {/* Compact Collapsible Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
        >
          <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white dark:bg-blue-600">
            <FileJson className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[14.5px] font-bold text-slate-900 dark:text-white">
                零知识探针配置导出（GitHub Actions / 本地微探针）
              </h2>
              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900">
                可导出 {verifiedStations.length}/{vault.length} 站
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                <Lock className="h-3 w-3 text-emerald-600" />
                纯本地零网络
              </span>
            </div>
            <p className="mt-0.5 text-[12px] text-slate-500 dark:text-slate-400">
              从已测通的 Vault Key 一键生成 <code className="font-mono">tools/probes.py</code> 目标配置，直接粘贴到 GitHub Secret{" "}
              <code className="font-mono">PROBE_TARGETS_JSON</code> 或保存为本地配置。
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
        >
          {expanded ? (
            <>
              收起面板 <ChevronUp className="h-3.5 w-3.5" />
            </>
          ) : (
            <>
              展开导出器 <ChevronDown className="h-3.5 w-3.5" />
            </>
          )}
        </button>
      </div>

      {expanded && (
        <div className="mt-4 space-y-4 border-t border-slate-200/80 pt-4 dark:border-slate-800">
          {/* Explicit Zero-Network Security Callout */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-3.5 py-2.5 text-[12px] font-medium text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-200">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>纯浏览器本地生成 · 零网络请求 · data/probe-targets.local.json 已加入 .gitignore</span>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Left Column: Station Selection & Budget Caps */}
            <div className="space-y-3 lg:col-span-6">
              {/* Budget Guardrails */}
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-bold text-slate-700 dark:text-slate-200">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-blue-600" />
                  每日探针熔断上限（防失控扣费）
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                      全局每日上限 (daily_call_cap)
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={globalCap}
                      onChange={(e) => setGlobalCap(clampPositiveInt(Number(e.target.value), DEFAULT_GLOBAL_CAP, 10000))}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                      单站每日上限 (perSiteCap)
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={5000}
                      value={perSiteCap}
                      onChange={(e) => setPerSiteCap(clampPositiveInt(Number(e.target.value), DEFAULT_PER_SITE_CAP, 5000))}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[12px] text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </label>
                </div>
              </div>

              {/* Vault Stations Checklist */}
              <div className="rounded-xl border border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-950/40">
                <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 dark:border-slate-800">
                  <span className="text-[11.5px] font-bold text-slate-700 dark:text-slate-200">
                    Vault 站点清单（已勾选 {exportDoc.targets.length} / {verifiedStations.length} 个已测通）
                  </span>
                  {verifiedStations.length >= 2 && (
                    <div className="flex items-center gap-2 text-[11px] font-semibold">
                      <button
                        type="button"
                        onClick={selectAllVerified}
                        className="text-blue-600 hover:underline dark:text-blue-400"
                      >
                        全选已测通
                      </button>
                      <button
                        type="button"
                        onClick={clearAllVerified}
                        className="text-slate-500 hover:text-slate-700 hover:underline dark:text-slate-400"
                      >
                        清空
                      </button>
                    </div>
                  )}
                </div>

                {stationSummaries.length === 0 ? (
                  <div className="px-3 py-6 text-center text-[12px] text-slate-400">
                    Vault 暂无已保存站点。先在上方管理舱录入中转站并测通 API Key 后，即可在此一键导出探针配置。
                  </div>
                ) : (
                  <ul className="max-h-[260px] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800/80">
                    {stationSummaries.map((st) => {
                      const checked = st.eligible && !deselected[st.domain];
                      return (
                        <li
                          key={st.domain}
                          className={`flex items-center justify-between gap-2.5 px-3 py-2 text-[12px] ${
                            st.eligible
                              ? "hover:bg-slate-50/80 dark:hover:bg-slate-900/60"
                              : "bg-slate-50/50 opacity-55 dark:bg-slate-950/70"
                          }`}
                        >
                          <label
                            className={`flex min-w-0 flex-1 items-center gap-2.5 ${
                              st.eligible ? "cursor-pointer" : "cursor-not-allowed"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={!st.eligible}
                              onChange={() => toggleDomain(st.domain)}
                              className="h-3.5 w-3.5 shrink-0 rounded border-slate-300 text-blue-600 disabled:cursor-not-allowed"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate font-mono font-bold text-slate-800 dark:text-slate-100">
                                  {st.domain}
                                </span>
                                {st.protocols.map((p) => (
                                  <span
                                    key={p}
                                    className="rounded bg-slate-100 px-1.5 py-0.2 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                                  >
                                    {p === "anthropic" ? "Anthropic" : "OpenAI"}
                                  </span>
                                ))}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10.5px] text-slate-500 dark:text-slate-400">
                                <span>{st.verifiedCount} 个已测模型</span>
                                <span>·</span>
                                <span>{formatTestedTime(st.lastTestedAt)}</span>
                              </div>
                            </div>
                          </label>

                          {st.eligible ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" />
                              已测通
                            </span>
                          ) : (
                            <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                              {st.ineligibleReason}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>

            {/* Right Column: Live Redacted JSON Preview + Action Buttons */}
            <div className="flex flex-col space-y-2.5 lg:col-span-6">
              <div className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="font-bold text-slate-700 dark:text-slate-200">
                  脱敏配置预览（屏幕仅显 <code className="font-mono">sk-***xxxx</code>）
                </span>
                <span className="font-mono text-[10.5px] text-slate-400">
                  {exportDoc.targets.length} 站 ·{" "}
                  {exportDoc.targets.reduce((sum, t) => sum + t.routes.length, 0)} 条路由
                </span>
              </div>

              <pre className="max-h-[260px] flex-1 overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-emerald-300 dark:border-slate-800">
                {redactedPreview}
              </pre>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={exportDoc.targets.length === 0}
                  onClick={() => void handleCopyJson()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-[12px] font-bold text-white shadow-xs transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {copyToast ? <Check className="h-3.5 w-3.5 shrink-0" /> : <Copy className="h-3.5 w-3.5 shrink-0" />}
                  <span>一键复制 JSON（粘贴到 GitHub Secret PROBE_TARGETS_JSON）</span>
                </button>
                <button
                  type="button"
                  disabled={exportDoc.targets.length === 0}
                  onClick={handleDownloadJson}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-[12px] font-bold text-slate-700 transition hover:border-blue-300 hover:bg-blue-50/50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {downloadedFlash ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>下载 probe-targets.local.json</span>
                </button>
              </div>

              {copyToast && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 px-3 py-1.5 text-[11.5px] font-semibold text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
                  {copyToast}
                </div>
              )}
              {downloadedFlash && (
                <div className="rounded-lg border border-blue-200 bg-blue-50/80 px-3 py-1.5 text-[11.5px] font-semibold text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300">
                  已下载 <code className="font-mono">probe-targets.local.json</code>（请放至仓库{" "}
                  <code className="font-mono">data/probe-targets.local.json</code>，该路径已被 .gitignore 忽略）
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
