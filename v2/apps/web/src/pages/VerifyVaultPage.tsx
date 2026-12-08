import { useMemo, useRef, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Grid2x2,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  XCircle,
  Zap,
} from "lucide-react";
import { fmtMoney, fmtRank, fmtSecZh, formatRelativeTime, type SiteDetailResponse } from "@relay/shared";
import { fetchLeaderboard, fetchSiteDetail, type KeyVerifyResult, verifyApiKey } from "../lib/api";
import { appStore, useAppStore, type VaultEntry } from "../lib/store";

type PresetId = "recommend" | "free" | "claude" | "scale";

const PRESETS: Array<{
  id: PresetId;
  label: string;
  desc: string;
  posterTitle: string;
  posterSub: string;
  query: { sort: string; onlyFree?: boolean; onlyClaudeCode?: boolean };
}> = [
  {
    id: "recommend",
    label: "稳妥推荐 Top 4",
    desc: "30天在线率高 + 综合口碑稳，适合作为主力与备用组合",
    posterTitle: "RelayPrice 精选 · 4 家稳妥高分 AI 中转站实测推荐",
    posterSub: "30天连续心跳稳态 · 旗舰价格透明可核验 · 点击官网即刻体验",
    query: { sort: "recommend" },
  },
  {
    id: "free",
    label: "免费试水 4 站",
    desc: "带免费额度或白嫖模型，先 4 窗开号测速再决定充值",
    posterTitle: "零门槛试水 · 4 家可免费体验 AI 中转站横向对比",
    posterSub: "支持白嫖/体验金实测 · 接口协议与稳定性实时监测",
    query: { sort: "recommend", onlyFree: true },
  },
  {
    id: "claude",
    label: "Claude Code 专享",
    desc: "支持 Anthropic 原生协议，适配 Claude Code / Cursor",
    posterTitle: "Claude Code 专享 · 4 家原生 Anthropic 协议中转站推荐",
    posterSub: "支持原生 Messages 端点与 Prompt 缓存 · 编码低延迟首选",
    query: { sort: "recommend", onlyClaudeCode: true },
  },
  {
    id: "scale",
    label: "全球热度大站",
    desc: "按 Tranco / CrUX 流量规模排序，高并发老牌站点",
    posterTitle: "全球热度大站 · 4 家高并发老牌 AI 中转站实测榜单",
    posterSub: "多源全球流量上榜 · 高可用线路与多节点备份",
    query: { sort: "scale" },
  },
];

const VAULT_TAGS = ["主力", "备用", "低价", "免费试"];

function maskApiKey(raw: string): string {
  const s = raw.trim();
  if (!s) return "未填写 Key";
  if (s.length <= 12) return `${s.slice(0, 3)}••••${s.slice(-2)}`;
  return `${s.slice(0, 7)}••••••${s.slice(-4)}`;
}

function MiniHeartbeat({ strip }: { strip?: string | null }) {
  const raw = (strip || "............").slice(-12).padStart(12, ".");
  const bars = raw.split("");
  return (
    <span className="inline-flex items-end gap-[2px]" title="近 12 段连续心跳（绿/蓝=在线 · 黄=偏慢 · 红=异常）">
      {bars.map((ch, idx) => (
        <span
          key={idx}
          className={`inline-block h-3 w-[4px] rounded-[1.5px] ${
            ch === "o" || ch === "1"
              ? "bg-emerald-500"
              : ch === "l"
                ? "bg-blue-400/90"
                : ch === "s" || ch === "W"
                  ? "bg-amber-500"
                  : ch === "e" || ch === "x" || ch === "0"
                    ? "bg-rose-500"
                    : "bg-slate-300 dark:bg-slate-700"
          }`}
        />
      ))}
    </span>
  );
}

export function VerifyVaultPage() {
  const { vault, monitorLog } = useAppStore();
  const [presetId, setPresetId] = useState<PresetId>("recommend");
  const preset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0]!;

  // Live recommended top-4 stations for selected preset (real D1 data)
  const { data: presetLb, isLoading: presetLoading } = useQuery({
    queryKey: ["verify-preset-lb", preset.id],
    queryFn: () => fetchLeaderboard({ ...preset.query, page: 1 }),
    staleTime: 120_000,
  });
  const top4 = useMemo(() => (presetLb?.rows ?? []).slice(0, 4), [presetLb]);

  // Fetch live stability/pricing telemetry for every station in local Key Vault
  const vaultDetailQueries = useQueries({
    queries: vault.map((v) => ({
      queryKey: ["site-detail", v.domain],
      queryFn: () => fetchSiteDetail(v.domain),
      staleTime: 180_000,
      retry: false,
    })),
  });

  const detailByDomain = useMemo(() => {
    const map = new Map<string, SiteDetailResponse>();
    vault.forEach((v, idx) => {
      const d = vaultDetailQueries[idx]?.data;
      if (d) map.set(v.domain, d);
    });
    return map;
  }, [vault, vaultDetailQueries]);

  // Manual tester form state
  const [baseUrl, setBaseUrl] = useState("https://");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("claude-sonnet-5-5");
  const [protocol, setProtocol] = useState<"openai" | "anthropic">("openai");
  const [tag, setTag] = useState("主力");
  const [note, setNote] = useState("");
  const [saveOnTest, setSaveOnTest] = useState(true);
  const [loading, setLoading] = useState(false);
  const [res, setRes] = useState<KeyVerifyResult | null>(null);

  // Vault UI controls
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [testingMap, setTestingMap] = useState<Record<string, boolean>>({});
  const [batchTesting, setBatchTesting] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = (msg: string, ms = 4200) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), ms);
  };

  const copyText = async (id: string, text: string, hint?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
      if (hint) showToast(hint, 2600);
    } catch {
      showToast("浏览器拒绝自动复制，请手动全选复制", 3200);
    }
  };

  const tileRegisterPopups = (sites: Array<{ domain: string; name: string }>) => {
    const targets = sites.slice(0, 4);
    if (targets.length === 0) return;
    const sw = window.screen.availWidth || 1440;
    const sh = window.screen.availHeight || 900;
    const cols = targets.length <= 1 ? 1 : 2;
    const rows = targets.length <= 2 ? 1 : 2;
    const w = Math.floor(sw / cols) - 12;
    const h = Math.floor(sh / rows) - 40;
    let opened = 0;
    targets.forEach((t, idx) => {
      const left = (idx % cols) * w;
      const top = Math.floor(idx / cols) * h;
      const win = window.open(
        `https://${t.domain}/register`,
        `rc_reg_${t.domain}`,
        `width=${w},height=${h},left=${left},top=${top},noopener`,
      );
      if (win) opened += 1;
    });
    if (opened < targets.length) {
      showToast(`已尝试并排打开 ${targets.length} 个注册页；若浏览器拦截了弹窗，请点地址栏「允许弹窗」或点卡片上的「注册↗」`, 6000);
    } else {
      showToast(`已并排弹出 ${opened} 个官方注册页！拿回 Key 后贴入下方即可一键并发测速`, 4500);
    }
  };

  const runVaultTest = async (entry: VaultEntry) => {
    if (!entry.apiKey.trim()) {
      showToast(`${entry.name} 尚未填写 API Key`, 3000);
      return false;
    }
    const useModel = entry.model?.trim() || "claude-sonnet-5-5";
    const useProto = entry.protocol || "openai";
    setTestingMap((p) => ({ ...p, [entry.domain]: true }));
    try {
      const out = await verifyApiKey({
        baseUrl: entry.baseUrl || `https://${entry.domain}`,
        apiKey: entry.apiKey.trim(),
        model: useModel,
        protocol: useProto,
      });
      appStore.updateVaultTest(entry.domain, {
        ok: out.ok,
        elapsedMs: out.elapsedMs,
        httpStatus: out.httpStatus,
        model: useModel,
        returnedModel: out.returnedModel ?? null,
        error: out.error,
        testedAt: out.checkedAt || new Date().toISOString(),
      });
      appStore.logMonitor({
        domain: entry.domain,
        name: entry.name,
        kind: "key_test",
        ok: out.ok,
        ms: out.elapsedMs,
        detail: out.ok
          ? `${useModel} 通畅 (${fmtSecZh(out.elapsedMs)})`
          : `失败 (HTTP ${out.httpStatus || "超时"}): ${(out.error || out.replyPreview || "").slice(0, 60)}`,
      });
      return out.ok;
    } catch (err) {
      appStore.updateVaultTest(entry.domain, {
        ok: false,
        elapsedMs: 0,
        httpStatus: 0,
        model: useModel,
        error: err instanceof Error ? err.message : "测试失败",
        testedAt: new Date().toISOString(),
      });
      return false;
    } finally {
      setTestingMap((p) => ({ ...p, [entry.domain]: false }));
    }
  };

  const handleBatchTestAll = async () => {
    const runnable = vault.filter((v) => v.apiKey.trim().length > 0);
    if (runnable.length === 0) {
      showToast("本机 Key 仓里还没有可测的 API Key，请先添加或从上方 4 窗注册拿 Key");
      return;
    }
    setBatchTesting(true);
    try {
      const results = await Promise.all(runnable.map((v) => runVaultTest(v)));
      const pass = results.filter(Boolean).length;
      showToast(`并发实测完成：${pass}/${runnable.length} 家 Key 连通正常，已更新本机测速成绩（可直接生成宣传海报）`, 5200);
    } finally {
      setBatchTesting(false);
    }
  };

  const parseHost = (rawUrl: string): string => {
    const trimmed = rawUrl.trim();
    try {
      return new URL(trimmed.startsWith("http") ? trimmed : `https://${trimmed}`).hostname.toLowerCase();
    } catch {
      return trimmed.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
    }
  };

  const handleSaveManualOnly = () => {
    const host = parseHost(baseUrl);
    if (!host || !host.includes(".") || !apiKey.trim()) {
      showToast("请填写有效的接口地址和 API Key");
      return;
    }
    const cleanUrl = baseUrl.trim().startsWith("http") ? baseUrl.trim() : `https://${host}`;
    appStore.upsertVault({
      domain: host,
      name: host,
      baseUrl: cleanUrl,
      apiKey: apiKey.trim(),
      note: note.trim(),
      model: model.trim() || "claude-sonnet-5-5",
      protocol,
      tag,
    });
    showToast(`已存入本机 Key 仓：${host}（仅存当前浏览器 localStorage）`);
  };

  const handleTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!baseUrl.trim() || !apiKey.trim()) return;
    const host = parseHost(baseUrl);
    const cleanUrl = baseUrl.trim().startsWith("http") ? baseUrl.trim() : `https://${host}`;
    setLoading(true);
    setRes(null);
    try {
      const out = await verifyApiKey({ baseUrl: cleanUrl, apiKey: apiKey.trim(), model: model.trim(), protocol });
      setRes(out);
      const snap = {
        ok: out.ok,
        elapsedMs: out.elapsedMs,
        httpStatus: out.httpStatus,
        model: model.trim() || "claude-sonnet-5-5",
        returnedModel: out.returnedModel ?? null,
        error: out.error,
        testedAt: out.checkedAt || new Date().toISOString(),
      };
      if (saveOnTest && host.includes(".")) {
        appStore.upsertVault({
          domain: host,
          name: host,
          baseUrl: cleanUrl,
          apiKey: apiKey.trim(),
          note: note.trim(),
          model: snap.model,
          protocol,
          tag,
          lastTest: snap,
        });
      }
      appStore.logMonitor({
        domain: host,
        name: host,
        kind: "key_test",
        ok: out.ok,
        ms: out.elapsedMs,
        detail: out.ok ? `${snap.model} 通过 (${fmtSecZh(out.elapsedMs)})` : `失败 (${out.httpStatus || "超时"})`,
      });
    } catch (err) {
      setRes({
        ok: false,
        httpStatus: 0,
        elapsedMs: 0,
        error: err instanceof Error ? err.message : "测试失败",
        checkedAt: new Date().toISOString(),
      });
    } finally {
      setLoading(false);
    }
  };

  const handleExportJson = () => {
    if (vault.length === 0) {
      showToast("本机 Key 仓为空，暂无可导出内容");
      return;
    }
    const payload = {
      exportedAt: new Date().toISOString(),
      source: "RelayPrice Local Key Vault",
      warning: "请妥善保管此本地备份文件，切勿公开上传",
      entries: vault,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `relayprice-keys-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${vault.length} 条本地 Key 备份 JSON`);
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "{}"));
        const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.entries) ? parsed.entries : [];
        if (list.length === 0) {
          showToast("未识别到有效的 Key 列表");
          return;
        }
        appStore.importVaultEntries(list);
        showToast(`已从本地备份导入并合并 ${list.length} 条 Key 记录`);
      } catch {
        showToast("JSON 文件格式无效，导入失败");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  return (
    <div className="space-y-5">
      {/* Page Title */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">多窗实战舱 · 推荐开号、测 Key 与宣传海报</h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            一键并行打开推荐 4 站注册与实测，集中管理自己的本机 API Key 与 30 天稳定性，并可一键生成带 RelayPrice Logo 的高清宣传对比海报（绝不泄露 Key 与余额）。
          </p>
        </div>
        {toast && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-800 shadow-xs dark:border-blue-900 dark:bg-blue-950/70 dark:text-blue-200">
            {toast}
          </div>
        )}
      </div>

      {/* SECTION 1: Recommended Top-4 Multi-Window Launchpad */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-blue-600 text-[10px] font-black text-white">
                RP
              </span>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                官方推荐组合 · 一键并行 4 窗注册与实测
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500">{preset.desc}</p>
          </div>

          {/* Preset Tabs */}
          <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs dark:border-slate-700 dark:bg-slate-950">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPresetId(p.id)}
                className={`rounded-lg px-2.5 py-1.5 font-bold transition-colors ${
                  presetId === p.id
                    ? "bg-blue-600 text-white shadow-xs"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* Live Top 4 Cards */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {presetLoading && top4.length === 0
            ? Array.from({ length: 4 }).map((_, i) => (
                <div
                  key={i}
                  className="h-36 animate-pulse rounded-xl border border-slate-100 bg-slate-50 dark:border-slate-800 dark:bg-slate-950"
                />
              ))
            : top4.map((row, idx) => {
                const saved = vault.find((v) => v.domain === row.domain);
                return (
                  <div
                    key={row.domain}
                    className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 transition-colors hover:border-blue-300 dark:border-slate-800 dark:bg-slate-950/60 dark:hover:border-blue-700"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-slate-900 font-mono text-[10px] font-bold text-white dark:bg-blue-600">
                              #{idx + 1}
                            </span>
                            <Link
                              href={`/site/${encodeURIComponent(row.domain)}`}
                              className="truncate text-sm font-extrabold text-slate-900 hover:text-blue-600 dark:text-white"
                            >
                              {row.name}
                            </Link>
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-slate-400">{row.domain}</div>
                        </div>
                        <span className="shrink-0 rounded-md bg-blue-50 px-1.5 py-0.5 font-mono text-[11px] font-extrabold text-blue-700 dark:bg-blue-950/70 dark:text-blue-300">
                          {row.grade} · {row.score.toFixed(0)}
                        </span>
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] tnum">
                        <span
                          className={`rounded px-1.5 py-0.5 font-bold ${
                            (row.uptime30d ?? 0) >= 98
                              ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                          }`}
                        >
                          30天 {row.uptime30d != null ? `${Math.round(row.uptime30d)}%` : "监测中"}
                        </span>
                        {row.medianMs != null && (
                          <span className="rounded bg-white px-1.5 py-0.5 font-semibold text-slate-600 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700">
                            {fmtSecZh(row.medianMs)}
                          </span>
                        )}
                        {row.trafficRank != null && (
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                            {fmtRank(row.trafficRank)}
                          </span>
                        )}
                      </div>

                      <div className="mt-2 flex items-center justify-between text-[11.5px] tnum">
                        <span className="text-slate-500">
                          {row.claude ? "Claude" : row.gpt ? "GPT" : "DeepSeek"} 月估
                        </span>
                        <span className="font-extrabold text-rose-600 dark:text-rose-400">
                          {row.claude
                            ? `${fmtMoney(row.claude.mon)}/月`
                            : row.gpt
                              ? `${fmtMoney(row.gpt.mon)}/月`
                              : row.deepseek
                                ? `${fmtMoney(row.deepseek.mon)}/月`
                                : "透明报价"}
                        </span>
                      </div>
                    </div>

                    <div className="mt-3 flex items-center gap-1.5 border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => window.open(`https://${row.domain}/register`, `rc_reg_${row.domain}`, "width=1080,height=760,noopener")}
                        className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700"
                      >
                        <UserPlus className="h-3 w-3" /> 注册↗
                      </button>
                      <button
                        type="button"
                        onClick={() => appStore.openMiniBrowser(row.domain, row.name)}
                        className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        开窗
                      </button>
                      <button
                        type="button"
                        onClick={() => appStore.openKeyTester(row.domain, row.name, `https://${row.domain}`)}
                        className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        {saved?.lastTest?.ok ? "✓ 已测" : "测Key"}
                      </button>
                    </div>
                  </div>
                );
              })}
        </div>

        {/* One-Click Launch Bar */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-blue-100 bg-gradient-to-r from-blue-50/90 via-indigo-50/70 to-slate-50 p-3 dark:border-blue-900/60 dark:from-blue-950/40 dark:via-indigo-950/30 dark:to-slate-950">
          <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
            <Sparkles className="h-4 w-4 shrink-0 text-blue-600" />
            <span>
              选中 <strong>{preset.label}</strong>（实时 Top {top4.length}）：支持 4 窗同屏观察、原生平铺注册，或一键出带 Logo 宣传对比图。
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={top4.length === 0}
              onClick={() =>
                appStore.openMultiWorkspace(
                  top4.map((r) => ({ domain: r.domain, name: r.name })),
                  "grid4",
                )
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-extrabold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
            >
              <Grid2x2 className="h-3.5 w-3.5" /> 一键 4 窗同屏打开
            </button>
            <button
              type="button"
              disabled={top4.length === 0}
              onClick={() => tileRegisterPopups(top4.map((r) => ({ domain: r.domain, name: r.name })))}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-extrabold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-50"
            >
              <UserPlus className="h-3.5 w-3.5" /> 一键并排开 4 个注册页
            </button>
            <button
              type="button"
              disabled={top4.length === 0}
              onClick={() =>
                appStore.openPromoPoster(
                  top4.map((r) => ({ domain: r.domain, name: r.name })),
                  preset.posterTitle,
                  preset.posterSub,
                )
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 px-3.5 py-2 text-xs font-extrabold text-white shadow-xs hover:from-indigo-700 hover:to-blue-700 disabled:opacity-50"
            >
              <ImageIcon className="h-3.5 w-3.5" /> 一键生成带 Logo 宣传海报
            </button>
          </div>
        </div>
      </section>

      {/* SECTION 2: Unified Stability + Private Key Management Console */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-extrabold text-slate-900 dark:text-white">
              <KeyRound className="h-5 w-5 text-blue-600" />
              我的本机 Key 稳定性与管理总控台（{vault.length} 家）
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              实时叠加 30 天在线率与心跳稳定性；一键并发测速、复制 Claude Code / .env 配置、本地 JSON 备份（所有 Key 严格仅存本机浏览器）。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={vault.length === 0 || batchTesting}
              onClick={handleBatchTestAll}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-blue-600"
            >
              {batchTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5 text-amber-400" />}
              {batchTesting ? "并发测速中…" : "并发测全部 Key"}
            </button>
            <button
              type="button"
              disabled={vault.length === 0}
              onClick={() =>
                appStore.openMultiWorkspace(
                  vault.slice(0, 4).map((v) => ({ domain: v.domain, name: v.name })),
                  vault.length >= 3 ? "grid4" : vault.length === 2 ? "split2" : "single",
                )
              }
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Grid2x2 className="h-3.5 w-3.5" /> 全部同屏开窗
            </button>
            <button
              type="button"
              disabled={vault.length === 0}
              onClick={() =>
                appStore.openPromoPoster(
                  vault.slice(0, 4).map((v) => ({ domain: v.domain, name: v.name })),
                  `自用实测 · ${Math.min(4, vault.length)} 家主力 AI 中转站稳定性与速度对比`,
                  "本机真 Key 实测连通 · 宣传图已自动隐藏全部私钥与钱包隐私",
                )
              }
              className="inline-flex items-center gap-1 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:from-indigo-700 hover:to-blue-700 disabled:opacity-50"
            >
              <ImageIcon className="h-3.5 w-3.5" /> 生成实测宣传海报
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              title="导出本地 JSON 备份"
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              <Download className="h-3.5 w-3.5" /> 导出
            </button>
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              title="从本地 JSON 恢复 Key 列表"
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              <Upload className="h-3.5 w-3.5" /> 导入
            </button>
            <input ref={importInputRef} type="file" accept=".json,application/json" onChange={handleImportJson} className="hidden" />
          </div>
        </div>

        {vault.length === 0 ? (
          <div className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-4 text-xs text-slate-500 sm:grid-cols-3 dark:border-slate-800 dark:bg-slate-950/40">
            <div className="flex items-start gap-2.5">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-100 font-bold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                1
              </span>
              <div>
                <div className="font-bold text-slate-800 dark:text-slate-100">点上方一键 4 窗开号</div>
                <p className="mt-0.5 text-[11.5px]">同屏并排打开推荐 4 站或直接弹出官方注册页，快速领取体验金与令牌。</p>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 font-bold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                2
              </span>
              <div>
                <div className="font-bold text-slate-800 dark:text-slate-100">粘贴 Key 测速并自动入舱</div>
                <p className="mt-0.5 text-[11.5px]">在下方或观察舱右侧贴入 sk-...，3 秒验证真伪速度并展示 30 天稳定性。</p>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-100 font-bold text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                3
              </span>
              <div>
                <div className="font-bold text-slate-800 dark:text-slate-100">一键出宣传图 & 复制配置</div>
                <p className="mt-0.5 text-[11.5px]">一键复制 Claude Code / .env 环境变量，或生成带 RelayPrice Logo 的高清对比海报。</p>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
            {vault.map((v) => {
              const det = detailByDomain.get(v.domain);
              const st = det?.station;
              const inf = ((st?.deepProfile || {}) as Record<string, any>).infra || {};
              const isRev = Boolean(revealed[v.domain]);
              const isTesting = Boolean(testingMap[v.domain]);
              const ccSnippet = `export ANTHROPIC_BASE_URL="${v.baseUrl || `https://${v.domain}`}"\nexport ANTHROPIC_AUTH_TOKEN="${v.apiKey}"`;
              const envSnippet = `OPENAI_BASE_URL="${(v.baseUrl || `https://${v.domain}`).replace(/\/$/, "")}/v1"\nOPENAI_API_KEY="${v.apiKey}"`;

              return (
                <div
                  key={v.domain}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div>
                    {/* Row 1: Identity + Live Stability */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Link
                            href={`/site/${encodeURIComponent(v.domain)}`}
                            className="truncate text-sm font-extrabold text-slate-900 hover:text-blue-600 dark:text-white"
                          >
                            {st?.name || v.name}
                          </Link>
                          {v.tag && (
                            <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                              {v.tag}
                            </span>
                          )}
                          {st && (
                            <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                              {st.grade} · {st.score.toFixed(0)}分
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-slate-400">{v.domain}</div>
                      </div>

                      {/* Live Key Test Pill */}
                      {v.lastTest ? (
                        <span
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold tnum ${
                            v.lastTest.ok
                              ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900"
                              : "bg-rose-50 text-rose-700 ring-1 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-900"
                          }`}
                        >
                          {v.lastTest.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                          {v.lastTest.ok
                            ? `实测 ${fmtSecZh(v.lastTest.elapsedMs)}`
                            : `HTTP ${v.lastTest.httpStatus || "超时"}`}
                          <span className="font-normal opacity-75">· {formatRelativeTime(v.lastTest.testedAt)}</span>
                        </span>
                      ) : (
                        <span className="rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-500 dark:bg-slate-800">
                          尚未本机测速
                        </span>
                      )}
                    </div>

                    {/* Row 2: 30-day Stability Strip & Infra Telemetry */}
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-2.5 py-2 dark:border-slate-800 dark:bg-slate-900">
                      <div className="flex items-center gap-2 tnum">
                        <MiniHeartbeat strip={st?.hbStrip} />
                        <span className="font-bold text-slate-800 dark:text-slate-100">
                          30天 {st?.uptime30d != null ? `${Math.round(st.uptime30d)}%` : "实时监控中"}
                        </span>
                        {st?.medianMs != null && (
                          <span className="text-slate-500">中位 {fmtSecZh(st.medianMs)}</span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-500">
                        {inf.cdn && <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">{inf.cdn}</span>}
                        {inf.countryLabel && <span className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">{inf.countryLabel}</span>}
                        {st?.trafficRank != null && (
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                            {fmtRank(st.trafficRank)}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Row 3: Masked Key + Reveal / Copy Raw Key */}
                    <div className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] dark:border-slate-700 dark:bg-slate-900">
                      <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200">
                        {isRev ? v.apiKey : maskApiKey(v.apiKey)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setRevealed((p) => ({ ...p, [v.domain]: !p[v.domain] }))}
                        title={isRev ? "隐藏明文 Key" : "查看明文 Key"}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
                      >
                        {isRev ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => copyText(`raw:${v.domain}`, v.apiKey, `已复制 ${v.name} 的 API Key`)}
                        title="复制 API Key"
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-blue-600 dark:hover:bg-slate-800"
                      >
                        {copiedId === `raw:${v.domain}` ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                      </button>
                    </div>

                    {/* Row 4: Quick Tag & Note Switcher */}
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1">
                        {VAULT_TAGS.map((tg) => (
                          <button
                            key={tg}
                            type="button"
                            onClick={() =>
                              appStore.upsertVault({
                                ...v,
                                tag: v.tag === tg ? "" : tg,
                              })
                            }
                            className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors ${
                              v.tag === tg
                                ? "bg-blue-600 text-white"
                                : "bg-slate-200/70 text-slate-600 hover:bg-slate-300/70 dark:bg-slate-800 dark:text-slate-300"
                            }`}
                          >
                            {tg}
                          </button>
                        ))}
                      </div>
                      <span className="truncate text-[11px] text-slate-400">
                        {v.note || `${v.model || "claude-sonnet-5-5"} · ${v.protocol === "anthropic" ? "Anthropic" : "OpenAI"}`}
                      </span>
                    </div>
                  </div>

                  {/* Row 5: Operations Toolbar */}
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-200/80 pt-2.5 dark:border-slate-800">
                    <button
                      type="button"
                      disabled={isTesting}
                      onClick={() => runVaultTest(v)}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-blue-700 disabled:opacity-60"
                    >
                      {isTesting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                      {isTesting ? "测速中…" : "一键测速"}
                    </button>
                    <button
                      type="button"
                      onClick={() => copyText(`cc:${v.domain}`, ccSnippet, `已复制 ${v.name} 的 Claude Code 环境变量`)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      {copiedId === `cc:${v.domain}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                      Claude Code
                    </button>
                    <button
                      type="button"
                      onClick={() => copyText(`env:${v.domain}`, envSnippet, `已复制 ${v.name} 的 OpenAI .env 配置`)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      {copiedId === `env:${v.domain}` ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                      .env
                    </button>
                    <button
                      type="button"
                      onClick={() => appStore.openMiniBrowser(v.domain, st?.name || v.name)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <ExternalLink className="h-3 w-3" /> 开窗
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBaseUrl(v.baseUrl || `https://${v.domain}`);
                        setApiKey(v.apiKey);
                        setModel(v.model || "claude-sonnet-5-5");
                        setProtocol(v.protocol || "openai");
                        setTag(v.tag || "主力");
                        setNote(v.note || "");
                        showToast(`已载入 ${v.name} 到下方测速表单，可修改模型或备注`);
                      }}
                      className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => appStore.removeVault(v.domain)}
                      title="从本机删除此 Key"
                      className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* SECTION 3: Manual Live Tester + Local Activity Log */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Live Key Tester & Add Custom Station */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <h2 className="flex items-center gap-2 text-base font-bold">
            <ShieldCheck className="h-5 w-5 text-blue-600" /> 添加自定义 Key · 现场测速与模型验真
          </h2>
          <form onSubmit={handleTest} className="mt-4 space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">中转站接口地址</label>
              <input
                type="url"
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.example.com"
                className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">API Key</label>
              <input
                type="password"
                required
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-..."
                className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">测试模型</label>
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">协议格式</label>
                <select
                  value={protocol}
                  onChange={(e) => setProtocol(e.target.value as "openai" | "anthropic")}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="openai">OpenAI 兼容</option>
                  <option value="anthropic">Anthropic 原生</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-[120px_1fr] gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">分类标签</label>
                <select
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  {VAULT_TAGS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">备注（选填）</label>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="如：实充 ¥20 / 官转缓存稳"
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={saveOnTest}
                onChange={(e) => setSaveOnTest(e.target.checked)}
                className="accent-blue-600"
              />
              测速后自动保存此 Key 到上方本机管理总控台（仅存本地浏览器）
            </label>

            <div className="grid grid-cols-[1fr_auto] gap-2">
              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                {loading ? "正在连接实测…" : "开始测速并入舱"}
              </button>
              <button
                type="button"
                onClick={handleSaveManualOnly}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <Plus className="h-3.5 w-3.5" /> 仅存本机
              </button>
            </div>
          </form>

          {res && (
            <div
              className={`mt-4 rounded-xl border p-4 text-xs ${
                res.ok
                  ? "border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/40"
                  : "border-rose-200 bg-rose-50/70 dark:border-rose-900 dark:bg-rose-950/40"
              }`}
            >
              <div className="flex items-center justify-between font-bold">
                <span className={`inline-flex items-center gap-1.5 ${res.ok ? "text-emerald-700" : "text-rose-700"}`}>
                  {res.ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                  {res.ok ? "测试通过" : `测试失败 (HTTP ${res.httpStatus || "超时"})`}
                </span>
                <span className="font-mono tnum">{fmtSecZh(res.elapsedMs)}</span>
              </div>
              {res.returnedModel && (
                <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                  实际返回模型：<code className="font-mono font-bold">{res.returnedModel}</code>
                </div>
              )}
              <div className="mt-2 rounded-lg bg-white/80 p-2.5 font-mono text-[11px] break-all dark:bg-slate-950/70">
                {res.error || res.replyPreview}
              </div>
            </div>
          )}
        </section>

        {/* Live Monitor Log */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <h2 className="flex items-center gap-2 text-base font-bold">
            <Activity className="h-5 w-5 text-emerald-600" /> 站内多窗与实测监控记录（近 {monitorLog.length} 条）
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            每次打开观察舱、并发测 Key 或提交脱敏众包资料，耗时与状态都会自动沉淀于此，方便你复盘对比各家稳定性。
          </p>
          {monitorLog.length === 0 ? (
            <div className="mt-4 rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-400 dark:border-slate-800">
              暂无记录，点击上方「一键 4 窗同屏打开」或测一条 Key 后会自动记录在这里。
            </div>
          ) : (
            <ul className="mt-3 max-h-[360px] space-y-1.5 overflow-y-auto pr-1">
              {monitorLog.slice(0, 25).map((ev) => (
                <li
                  key={ev.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-950"
                >
                  <span className="truncate">
                    <span className={ev.ok ? "font-bold text-emerald-600" : "font-bold text-rose-600"}>
                      {ev.ok ? "●" : "✕"}
                    </span>{" "}
                    <strong>{ev.name}</strong> · <span className="text-slate-600 dark:text-slate-300">{ev.detail}</span>
                  </span>
                  <span className="ml-2 shrink-0 font-mono text-[10.5px] text-slate-400">
                    {new Date(ev.ts).toLocaleTimeString("zh-CN", { hour12: false })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
