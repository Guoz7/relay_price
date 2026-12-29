import { type FormEvent, useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import {
  Activity,
  CalendarCheck,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Loader2,
  Pencil,
  Plus,
  Search,
  Share2,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { verifyApiKey } from "../lib/api";
import { saveEncryptedSiteBundle } from "../lib/e2eeCloudVault";
import {
  appStore,
  getLocalDateStr,
  useAppStore,
  type VaultEntry,
  type VaultKeyItem,
} from "../lib/store";
import { StationBrandAvatar } from "./StationBrandMark";

export interface SharedCharityItem {
  /** Station name */
  n: string;
  /** Base URL (https://...) */
  u: string;
  /** Recommended free model */
  m?: string;
  /** Recommended 0x group name */
  g?: string;
  /** Public note / invite code / redeem hint (NO API keys) */
  d?: string;
  /** Supports daily check-in */
  c?: boolean;
}

export interface SharedCharityPack {
  v: 1;
  title: string;
  items: SharedCharityItem[];
}

export interface MyCharityHubProps {
  /** Optional shared pack decoded from ?pack=... in URL */
  incomingPack?: SharedCharityPack | null;
  onDismissIncomingPack?: () => void;
  /** Optional newly added domain to highlight & open quick-key input */
  focusDomain?: string | null;
  onClearFocusDomain?: () => void;
  /** Jump to aggregated failover chat tab */
  onOpenInvokePool?: (seed?: { name?: string; baseUrl?: string; model?: string; protocol?: "openai" | "anthropic" }) => void;
  /** Jump back to charity directory tab */
  onOpenDirectory?: () => void;
}

type HubFilter = "all" | "with_key" | "checkin_todo";
type ExportFormat = "env" | "claude_code" | "new_api_json" | "text";

const MAX_SHARE_ITEMS = 25;
const MAX_SHARE_ENCODED_LEN = 16_000;

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(b64: string): string {
  const padded = b64.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function sanitizePublicUrl(raw: string): { baseUrl: string; domain: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const host = parsed.hostname.trim().toLowerCase();
    if (!host || !host.includes(".") || host.includes("*")) return null;
    return { baseUrl: `${parsed.protocol}//${parsed.host}`, domain: host };
  } catch {
    return null;
  }
}

/** Strip any accidental API key strings from public notes before encoding a share link. */
function scrubKeyLikeTokens(text: string): string {
  return text
    .replace(/\b(?:sk|rk|pk|ak|api)[-_][A-Za-z0-9_-]{14,}\b/gi, "[已自动隐藏密钥]")
    .replace(/\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi, "[已自动隐藏密钥]")
    .trim();
}

export function encodeSharedCharityPack(pack: SharedCharityPack): string {
  const cleanItems: SharedCharityItem[] = [];
  for (const it of pack.items.slice(0, MAX_SHARE_ITEMS)) {
    const parsed = sanitizePublicUrl(it.u);
    if (!parsed) continue;
    cleanItems.push({
      n: (it.n || parsed.domain).trim().slice(0, 40),
      u: parsed.baseUrl,
      ...(it.m?.trim() ? { m: it.m.trim().slice(0, 64) } : {}),
      ...(it.g?.trim() ? { g: it.g.trim().slice(0, 40) } : {}),
      ...(it.d?.trim() ? { d: scrubKeyLikeTokens(it.d).slice(0, 120) } : {}),
      ...(it.c ? { c: true } : {}),
    });
  }
  const payload: SharedCharityPack = {
    v: 1,
    title: (pack.title || "我的公益站合集").trim().slice(0, 40),
    items: cleanItems,
  };
  return toBase64Url(JSON.stringify(payload));
}

export function decodeSharedCharityPack(encoded: string | null | undefined): SharedCharityPack | null {
  if (!encoded || encoded.length > MAX_SHARE_ENCODED_LEN) return null;
  try {
    const raw = JSON.parse(fromBase64Url(encoded)) as Partial<SharedCharityPack>;
    if (raw?.v !== 1 || !Array.isArray(raw.items)) return null;
    const items: SharedCharityItem[] = [];
    const seen = new Set<string>();
    for (const item of raw.items.slice(0, MAX_SHARE_ITEMS)) {
      if (!item || typeof item !== "object" || typeof item.u !== "string") continue;
      const parsed = sanitizePublicUrl(item.u);
      if (!parsed || seen.has(parsed.domain)) continue;
      seen.add(parsed.domain);
      items.push({
        n: typeof item.n === "string" && item.n.trim() ? item.n.trim().slice(0, 40) : parsed.domain,
        u: parsed.baseUrl,
        m: typeof item.m === "string" && item.m.trim() ? item.m.trim().slice(0, 64) : undefined,
        g: typeof item.g === "string" && item.g.trim() ? item.g.trim().slice(0, 40) : undefined,
        d: typeof item.d === "string" && item.d.trim() ? scrubKeyLikeTokens(item.d).slice(0, 120) : undefined,
        c: Boolean(item.c),
      });
    }
    if (items.length === 0) return null;
    return {
      v: 1,
      title: typeof raw.title === "string" && raw.title.trim() ? raw.title.trim().slice(0, 40) : "好友分享的公益站合集",
      items,
    };
  } catch {
    return null;
  }
}

async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  if (typeof document === "undefined") return false;
  try {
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

function maskKey(key: string): string {
  const k = key.trim();
  if (k.length <= 10) return "••••••••";
  return `${k.slice(0, 6)}••••${k.slice(-4)}`;
}

function getAllEntryKeys(entry: VaultEntry): VaultKeyItem[] {
  if (entry.keys && entry.keys.length > 0) {
    return entry.keys.filter((k) => Boolean(k.apiKey?.trim()));
  }
  if (entry.apiKey?.trim()) {
    return [
      {
        id: "primary",
        label: "默认 Key",
        apiKey: entry.apiKey.trim(),
        model: entry.model,
        protocol: entry.protocol,
        lastTest: entry.lastTest ?? null,
        createdAt: entry.savedAt,
      },
    ];
  }
  return [];
}

function isCheckinTracked(entry: VaultEntry): boolean {
  return entry.checkinSupported === true || (entry.checkinSupported !== false && entry.tag === "免费试");
}

function buildExportPayload(entries: VaultEntry[], fmt: ExportFormat): string {
  if (fmt === "env") {
    return entries
      .map((e, idx) => {
        const keys = getAllEntryKeys(e);
        const k = keys[0]?.apiKey || "YOUR_API_KEY";
        const model = keys[0]?.model || e.model || "deepseek-v4.1-flash";
        const slug = e.domain.replace(/[^a-zA-Z0-9]+/g, "_").toUpperCase();
        return [
          `# ${idx + 1}. ${e.name} (${e.domain})${e.note ? ` — ${e.note}` : ""}`,
          `OPENAI_BASE_URL_${slug}=${e.baseUrl.replace(/\/+$/, "")}/v1`,
          `OPENAI_API_KEY_${slug}=${k}`,
          `OPENAI_MODEL_${slug}=${model}`,
        ].join("\n");
      })
      .join("\n\n");
  }

  if (fmt === "claude_code") {
    const first = entries[0];
    if (!first) return "";
    const keys = getAllEntryKeys(first);
    const k = keys[0]?.apiKey || "YOUR_API_KEY";
    const base = first.baseUrl.replace(/\/+$/, "");
    const model = keys[0]?.model || first.model || "claude-sonnet-5-5";
    return [
      `# ${first.name} (${first.domain}) — Claude Code / Anthropic 协议`,
      `export ANTHROPIC_BASE_URL="${base}"`,
      `export ANTHROPIC_AUTH_TOKEN="${k}"`,
      `export ANTHROPIC_MODEL="${model}"`,
    ].join("\n");
  }

  if (fmt === "new_api_json") {
    const channels = entries.map((e) => {
      const keys = getAllEntryKeys(e);
      return {
        name: e.name,
        type: 1,
        base_url: e.baseUrl.replace(/\/+$/, ""),
        key: keys[0]?.apiKey || "",
        models: keys[0]?.model || e.model || "deepseek-v4.1-flash",
        group: keys[0]?.groupName || "default",
        tag: e.tag || "公益站",
        note: e.note || "",
      };
    });
    return JSON.stringify(channels, null, 2);
  }

  // Plain text recommendation card (keys ALWAYS scrubbed)
  return entries
    .map((e, idx) => {
      const keys = getAllEntryKeys(e);
      const model = keys[0]?.model || e.model;
      const group = keys[0]?.groupName;
      const parts = [
        `${idx + 1}. ${e.name} — ${e.baseUrl}`,
        model ? `模型：${model}` : "",
        group ? `分组：${group}` : "",
        isCheckinTracked(e) ? "支持每日签到" : "",
        e.note ? `备注：${scrubKeyLikeTokens(e.note)}` : "",
      ].filter(Boolean);
      return parts.join(" | ");
    })
    .join("\n");
}

export function MyCharityHub({
  incomingPack,
  onDismissIncomingPack,
  focusDomain,
  onClearFocusDomain,
  onOpenInvokePool,
  onOpenDirectory,
}: MyCharityHubProps) {
  const { vault, authToken, authUnlocked } = useAppStore();
  const today = getLocalDateStr();

  const [filter, setFilter] = useState<HubFilter>("all");
  const [search, setSearch] = useState("");
  const [selectedDomains, setSelectedDomains] = useState<string[]>([]);

  // Inline panels
  const [showAddForm, setShowAddForm] = useState(false);
  const [addName, setAddName] = useState("");
  const [addUrl, setAddUrl] = useState("");
  const [addKey, setAddKey] = useState("");
  const [addModel, setAddModel] = useState("deepseek-v4.1-flash");
  const [addGroup, setAddGroup] = useState("");
  const [addNote, setAddNote] = useState("");
  const [addCheckin, setAddCheckin] = useState(true);
  const [addErr, setAddErr] = useState<string | null>(null);

  // Per-row quick key add & note edit & reveal
  const [addingKeyDom, setAddingKeyDom] = useState<string | null>(focusDomain || null);
  const [newKeyVal, setNewKeyVal] = useState("");
  const [newKeyLabel, setNewKeyLabel] = useState("");
  const [newKeyModel, setNewKeyModel] = useState("");
  const [newKeyGroup, setNewKeyGroup] = useState("");
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [editingNoteDom, setEditingNoteDom] = useState<string | null>(null);
  const [editingNoteVal, setEditingNoteVal] = useState("");

  // Share & Export drawers
  const [activeTool, setActiveTool] = useState<"none" | "share" | "export">("none");
  const [shareTitle, setShareTitle] = useState("我自用的免费公益站清单");
  const [shareCopyState, setShareCopyState] = useState<"idle" | "link" | "text" | "fail">("idle");
  const [exportFmt, setExportFmt] = useState<ExportFormat>("env");
  const [exportCopyState, setExportCopyState] = useState<"idle" | "ok" | "fail">("idle");

  // Batch & single live probe state
  const [probingDom, setProbingDom] = useState<Record<string, boolean>>({});
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);

  // Sync focusDomain when navigated from directory "+ 收进管家"
  useEffect(() => {
    if (focusDomain) {
      setAddingKeyDom(focusDomain.trim().toLowerCase());
    }
  }, [focusDomain]);

  const stats = useMemo(() => {
    let withKey = 0;
    let checkinTodo = 0;
    let checkinDone = 0;
    for (const v of vault) {
      if (getAllEntryKeys(v).length > 0) withKey += 1;
      if (isCheckinTracked(v)) {
        if (v.lastCheckinDate === today) checkinDone += 1;
        else checkinTodo += 1;
      }
    }
    return { total: vault.length, withKey, checkinTodo, checkinDone };
  }, [vault, today]);

  const filteredVault = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return vault.filter((entry) => {
      if (filter === "with_key" && getAllEntryKeys(entry).length === 0) return false;
      if (filter === "checkin_todo" && (!isCheckinTracked(entry) || entry.lastCheckinDate === today)) return false;
      if (!kw) return true;
      const keys = getAllEntryKeys(entry);
      const hay = [
        entry.name,
        entry.domain,
        entry.baseUrl,
        entry.note,
        entry.model,
        ...keys.map((k) => `${k.label} ${k.groupName || ""} ${k.model || ""}`),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(kw);
    });
  }, [vault, filter, search, today]);

  const targetEntries = useMemo(() => {
    if (selectedDomains.length > 0) {
      const set = new Set(selectedDomains);
      const picked = vault.filter((v) => set.has(v.domain));
      if (picked.length > 0) return picked;
    }
    return filteredVault.length > 0 ? filteredVault : vault;
  }, [selectedDomains, vault, filteredVault]);

  const shareUrl = useMemo(() => {
    if (targetEntries.length === 0) return "";
    const pack: SharedCharityPack = {
      v: 1,
      title: shareTitle.trim() || "我自用的免费公益站清单",
      items: targetEntries.map((e) => {
        const firstKey = getAllEntryKeys(e)[0];
        return {
          n: e.name,
          u: e.baseUrl || `https://${e.domain}`,
          m: firstKey?.model || e.model,
          g: firstKey?.groupName,
          d: e.note,
          c: isCheckinTracked(e),
        };
      }),
    };
    const encoded = encodeSharedCharityPack(pack);
    const origin = typeof window !== "undefined" && window.location.origin ? window.location.origin : "https://agentied.work";
    return `${origin}/free?tab=hub&pack=${encoded}`;
  }, [targetEntries, shareTitle]);

  const exportText = useMemo(
    () => buildExportPayload(targetEntries, exportFmt),
    [targetEntries, exportFmt],
  );

  const toggleSelect = (domain: string) => {
    setSelectedDomains((prev) =>
      prev.includes(domain) ? prev.filter((d) => d !== domain) : [...prev, domain],
    );
  };

  const toggleSelectAll = () => {
    const visibleDoms = filteredVault.map((v) => v.domain);
    const allSelected = visibleDoms.length > 0 && visibleDoms.every((d) => selectedDomains.includes(d));
    setSelectedDomains(allSelected ? [] : visibleDoms);
  };

  const handleCopyWithId = async (id: string, text: string) => {
    const ok = await copyText(text);
    setCopiedId(ok ? id : `fail:${id}`);
    setTimeout(() => setCopiedId((prev) => (prev === id || prev === `fail:${id}` ? null : prev)), 1800);
  };

  const handleAddManualSite = (e: FormEvent) => {
    e.preventDefault();
    setAddErr(null);
    const parsed = sanitizePublicUrl(addUrl);
    if (!parsed) {
      setAddErr("请填写有效网址，例如 https://free.example.com");
      return;
    }
    const cleanName = addName.trim() || parsed.domain;
    const cleanKey = addKey.trim();
    const cleanModel = addModel.trim() || "deepseek-v4.1-flash";
    const cleanGroup = addGroup.trim();
    const cleanNote = addNote.trim() || "公益免费站";

    appStore.upsertVault({
      domain: parsed.domain,
      name: cleanName,
      baseUrl: parsed.baseUrl,
      apiKey: cleanKey,
      note: cleanNote,
      model: cleanModel,
      protocol: cleanModel.toLowerCase().includes("claude") ? "anthropic" : "openai",
      tag: "免费试",
      status: cleanKey ? "using" : "registered",
      checkinSupported: addCheckin,
    });
    if (cleanKey) {
      appStore.addKeyToSite(parsed.domain, cleanName, {
        label: cleanGroup ? `${cleanGroup} Key` : "公益 Key",
        apiKey: cleanKey,
        groupName: cleanGroup || undefined,
        model: cleanModel,
        protocol: cleanModel.toLowerCase().includes("claude") ? "anthropic" : "openai",
      });
    }
    if (authToken && authUnlocked) {
      void saveEncryptedSiteBundle(
        parsed.domain,
        { domain: parsed.domain, apiKey: cleanKey || undefined, notes: cleanNote },
        authToken,
      );
    }
    setAddName("");
    setAddUrl("");
    setAddKey("");
    setAddGroup("");
    setAddNote("");
    setShowAddForm(false);
  };

  const handleSaveInlineKey = (entry: VaultEntry, e: FormEvent) => {
    e.preventDefault();
    const k = newKeyVal.trim();
    if (!k) return;
    const model = newKeyModel.trim() || entry.model || "deepseek-v4.1-flash";
    const group = newKeyGroup.trim();
    const label = newKeyLabel.trim() || (group ? `${group} Key` : `Key #${getAllEntryKeys(entry).length + 1}`);
    appStore.addKeyToSite(entry.domain, entry.name, {
      label,
      apiKey: k,
      groupName: group || undefined,
      model,
      protocol: model.toLowerCase().includes("claude") ? "anthropic" : "openai",
    });
    setNewKeyVal("");
    setNewKeyLabel("");
    setNewKeyModel("");
    setNewKeyGroup("");
    setAddingKeyDom(null);
    onClearFocusDomain?.();
  };

  const handleProbeEntry = async (entry: VaultEntry) => {
    const firstKey = getAllEntryKeys(entry)[0];
    if (!firstKey) return;
    setProbingDom((prev) => ({ ...prev, [entry.domain]: true }));
    try {
      const model = firstKey.model || entry.model || "deepseek-v4.1-flash";
      const protocol = firstKey.protocol || entry.protocol || (model.toLowerCase().includes("claude") ? "anthropic" : "openai");
      const res = await verifyApiKey({
        baseUrl: entry.baseUrl || `https://${entry.domain}`,
        apiKey: firstKey.apiKey,
        model,
        protocol,
      });
      appStore.updateVaultTest(
        entry.domain,
        {
          ok: res.ok,
          elapsedMs: res.elapsedMs,
          httpStatus: res.httpStatus,
          model,
          returnedModel: res.returnedModel,
          error: res.error,
          testedAt: res.checkedAt || new Date().toISOString(),
        },
        firstKey.id !== "primary" ? firstKey.id : undefined,
      );
    } catch (err) {
      appStore.updateVaultTest(
        entry.domain,
        {
          ok: false,
          elapsedMs: 0,
          httpStatus: 0,
          model: firstKey.model || entry.model || "deepseek-v4.1-flash",
          error: err instanceof Error ? err.message : "请求失败",
          testedAt: new Date().toISOString(),
        },
        firstKey.id !== "primary" ? firstKey.id : undefined,
      );
    } finally {
      setProbingDom((prev) => ({ ...prev, [entry.domain]: false }));
    }
  };

  const handleBatchProbe = async () => {
    const candidates = targetEntries.filter((e) => getAllEntryKeys(e).length > 0);
    if (candidates.length === 0 || batchProgress) return;
    setBatchProgress({ done: 0, total: candidates.length });
    let done = 0;
    for (const entry of candidates) {
      await handleProbeEntry(entry);
      done += 1;
      setBatchProgress({ done, total: candidates.length });
    }
    setTimeout(() => setBatchProgress(null), 1500);
  };

  const handleImportSharedPack = () => {
    if (!incomingPack) return;
    let added = 0;
    for (const it of incomingPack.items) {
      const parsed = sanitizePublicUrl(it.u);
      if (!parsed) continue;
      const existing = vault.find((v) => v.domain === parsed.domain);
      appStore.upsertVault({
        domain: parsed.domain,
        name: existing?.name || it.n || parsed.domain,
        baseUrl: existing?.baseUrl || parsed.baseUrl,
        apiKey: existing?.apiKey || "",
        model: existing?.model || it.m || "deepseek-v4.1-flash",
        protocol: existing?.protocol || (it.m?.toLowerCase().includes("claude") ? "anthropic" : "openai"),
        note: existing?.note || [it.g ? `分组：${it.g}` : "", it.d || ""].filter(Boolean).join(" · ") || "来自好友分享合集",
        tag: existing?.tag || "免费试",
        status: existing?.status || "registered",
        checkinSupported: existing?.checkinSupported ?? Boolean(it.c),
      });
      added += 1;
    }
    setImportNotice(`已成功导入 ${added} 家公益站到你的管家（不含任何他人密钥）`);
    onDismissIncomingPack?.();
    setTimeout(() => setImportNotice(null), 4000);
  };

  const handleDownloadExport = () => {
    if (!exportText) return;
    const ext = exportFmt === "new_api_json" ? "json" : exportFmt === "text" ? "txt" : "env";
    const blob = new Blob([exportText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `charity-stations-${today}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-w-0">
      {/* Incoming Shared Pack Preview Banner */}
      {incomingPack && (
        <section className="border-b border-emerald-200/80 bg-emerald-50/55 px-4 py-3.5 dark:border-emerald-900/70 dark:bg-emerald-950/25">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <Share2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                <h2 className="text-[14px] font-bold text-slate-900 dark:text-white">
                  收到分享合集：{incomingPack.title}（{incomingPack.items.length} 家公益站）
                </h2>
              </div>
              <p className="text-[12px] text-slate-600 dark:text-slate-300">
                仅包含站点地址、推荐免费模型、分组与公开备注（不含任何 API Key），导入后即可统一签到、贴 Key 与聚合直调。
              </p>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {incomingPack.items.slice(0, 8).map((it) => (
                  <span
                    key={it.u}
                    className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-0.5 text-[11.5px] font-medium text-slate-700 ring-1 ring-emerald-200/80 dark:bg-slate-900 dark:text-slate-200 dark:ring-emerald-800/70"
                  >
                    <span>{it.n}</span>
                    {it.m && <span className="font-mono text-[10.5px] text-slate-400">{it.m}</span>}
                  </span>
                ))}
                {incomingPack.items.length > 8 && (
                  <span className="text-[11px] text-slate-500">+{incomingPack.items.length - 8} 家</span>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={handleImportSharedPack}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-[12px] font-semibold text-white transition-colors hover:bg-emerald-700"
              >
                <Plus className="h-3.5 w-3.5" />
                一键全部导入
              </button>
              <button
                type="button"
                onClick={onDismissIncomingPack}
                className="inline-flex h-8 items-center rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                忽略
              </button>
            </div>
          </div>
        </section>
      )}

      {importNotice && (
        <div className="flex items-center justify-between border-b border-emerald-200/70 bg-emerald-50/70 px-4 py-2 text-[12px] font-medium text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-300">
          <span className="inline-flex items-center gap-1.5">
            <Check className="h-3.5 w-3.5" />
            {importNotice}
          </span>
          <button type="button" onClick={() => setImportNotice(null)} className="text-emerald-600 hover:text-emerald-900">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top Toolbar: Filter Pills + Search + Power Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200/80 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "all" as const, label: "全部站点", count: stats.total },
              { id: "with_key" as const, label: "已配 Key", count: stats.withKey },
              { id: "checkin_todo" as const, label: "今日待签", count: stats.checkinTodo },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition-colors tnum ${
                  active
                    ? "bg-slate-900 font-semibold text-white dark:bg-blue-600"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <span>{tab.label}</span>
                {tab.count > 0 && (
                  <span
                    className={`rounded px-1.5 py-px font-mono text-[10.5px] ${
                      active
                        ? "bg-white/20 text-white"
                        : tab.id === "checkin_todo"
                          ? "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300"
                          : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}

          <div className="relative ml-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜站点 / 模型 / 备注..."
              className="h-8 w-44 rounded-lg border border-slate-200 bg-slate-50/70 pl-8 pr-2.5 text-[12px] text-slate-800 placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setShowAddForm((v) => !v);
              setActiveTool("none");
            }}
            className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-3 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700"
          >
            <Plus className="h-3.5 w-3.5" />
            添加公益站
          </button>

          <button
            type="button"
            onClick={() => void handleBatchProbe()}
            disabled={stats.withKey === 0 || Boolean(batchProgress)}
            title="使用你已保存的 API Key 依次发起轻量连通性验证"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            {batchProgress ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                <span className="tnum">测活 {batchProgress.done}/{batchProgress.total}</span>
              </>
            ) : (
              <>
                <Activity className="h-3.5 w-3.5 text-emerald-600" />
                <span>一键测活</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTool((cur) => (cur === "share" ? "none" : "share"));
              setShowAddForm(false);
            }}
            disabled={vault.length === 0}
            className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[12px] font-medium transition-colors disabled:opacity-45 ${
              activeTool === "share"
                ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                : "border-slate-200 bg-white text-slate-700 hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            }`}
          >
            <Share2 className="h-3.5 w-3.5" />
            <span>生成分享链接{selectedDomains.length > 0 ? ` (${selectedDomains.length})` : ""}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTool((cur) => (cur === "export" ? "none" : "export"));
              setShowAddForm(false);
            }}
            disabled={vault.length === 0}
            className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[12px] font-medium transition-colors disabled:opacity-45 ${
              activeTool === "export"
                ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            <span>导出配置</span>
          </button>
        </div>
      </div>

      {/* Inline Add Charity Site Form */}
      {showAddForm && (
        <form
          onSubmit={handleAddManualSite}
          className="border-b border-slate-200/80 bg-slate-50/80 px-4 py-3.5 dark:border-slate-800 dark:bg-slate-950/60"
        >
          <div className="mb-2.5 flex items-center justify-between">
            <span className="text-[13px] font-semibold text-slate-900 dark:text-white">
              添加自定义 / 外部公益站（Key 仅保存在本地及你的加密保险箱）
            </span>
            <button type="button" onClick={() => setShowAddForm(false)} className="text-slate-400 hover:text-slate-700">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6">
            <input
              type="text"
              value={addName}
              onChange={(e) => setAddName(e.target.value)}
              placeholder="站点名称（如 公益小站）"
              className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] dark:border-slate-700 dark:bg-slate-900"
            />
            <input
              type="text"
              required
              value={addUrl}
              onChange={(e) => setAddUrl(e.target.value)}
              placeholder="站点网址（如 https://api.xxx.com）*"
              className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-[12px] dark:border-slate-700 dark:bg-slate-900 lg:col-span-2"
            />
            <input
              type="password"
              value={addKey}
              onChange={(e) => setAddKey(e.target.value)}
              placeholder="API Key（可选，随时可补）"
              className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-[12px] dark:border-slate-700 dark:bg-slate-900"
            />
            <input
              type="text"
              value={addModel}
              onChange={(e) => setAddModel(e.target.value)}
              placeholder="常用免费模型"
              className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-[12px] dark:border-slate-700 dark:bg-slate-900"
            />
            <input
              type="text"
              value={addGroup}
              onChange={(e) => setAddGroup(e.target.value)}
              placeholder="0倍率分组名（可选）"
              className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-1 flex-wrap items-center gap-3">
              <input
                type="text"
                value={addNote}
                onChange={(e) => setAddNote(e.target.value)}
                placeholder="备注：邀请码 / 兑换口令 / 限流说明（公开分享时可见）"
                className="h-8 min-w-[240px] flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] dark:border-slate-700 dark:bg-slate-900"
              />
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={addCheckin}
                  onChange={(e) => setAddCheckin(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>开启每日签到打卡提醒</span>
              </label>
            </div>
            <div className="flex items-center gap-2">
              {addErr && <span className="text-[11.5px] text-rose-600">{addErr}</span>}
              <button
                type="submit"
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-slate-900 px-3.5 text-[12px] font-semibold text-white hover:bg-slate-800 dark:bg-blue-600"
              >
                <Check className="h-3.5 w-3.5" />
                保存到管家
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Shareable Pack Generator Panel (Zero-Key Safe by Construction) */}
      {activeTool === "share" && vault.length > 0 && (
        <section className="border-b border-emerald-200/80 bg-emerald-50/40 px-4 py-3.5 dark:border-emerald-900/60 dark:bg-emerald-950/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                一键打包分享 {targetEntries.length} 家公益站（自动剔除全部 API Key 与密码）
              </span>
            </div>
            <button type="button" onClick={() => setActiveTool("none")} className="text-slate-400 hover:text-slate-700">
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-1 text-[11.5px] text-slate-600 dark:text-slate-400">
            好友打开链接可直接预览你整理的站点、免费模型、0 倍率分组与备注，并一键导入到他的公益站管家。{selectedDomains.length > 0 ? `当前已勾选 ${selectedDomains.length} 家。` : "可在下方列表勾选指定站点，未勾选时默认打包当前列表。"}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={shareTitle}
              onChange={(e) => setShareTitle(e.target.value)}
              placeholder="合集标题（如 我的 5 个主力公益站）"
              className="h-8 w-56 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] dark:border-slate-700 dark:bg-slate-900"
            />
            <input
              type="text"
              readOnly
              value={shareUrl}
              onFocus={(e) => e.currentTarget.select()}
              className="h-8 min-w-[220px] flex-1 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            />
            <button
              type="button"
              onClick={async () => {
                const ok = await copyText(shareUrl);
                setShareCopyState(ok ? "link" : "fail");
                setTimeout(() => setShareCopyState("idle"), 2200);
              }}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-[12px] font-semibold text-white hover:bg-emerald-700"
            >
              {shareCopyState === "link" ? <Check className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}
              <span>{shareCopyState === "link" ? "已复制链接" : shareCopyState === "fail" ? "复制失败" : "复制分享链接"}</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                const ok = await copyText(buildExportPayload(targetEntries, "text"));
                setShareCopyState(ok ? "text" : "fail");
                setTimeout(() => setShareCopyState("idle"), 2200);
              }}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 text-[12px] font-medium text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
            >
              {shareCopyState === "text" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{shareCopyState === "text" ? "已复制清单" : "复制文字清单"}</span>
            </button>
          </div>
        </section>
      )}

      {/* Local Config Export Panel */}
      {activeTool === "export" && vault.length > 0 && (
        <section className="border-b border-blue-200/80 bg-blue-50/35 px-4 py-3.5 dark:border-blue-900/60 dark:bg-blue-950/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                导出本地配置（{targetEntries.length} 家站点）
              </span>
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: "env" as const, label: ".env 环境变量" },
                    { id: "claude_code" as const, label: "Claude Code" },
                    { id: "new_api_json" as const, label: "New API 渠道 JSON" },
                    { id: "text" as const, label: "无密纯文本" },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setExportFmt(f.id)}
                    className={`rounded-md px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                      exportFmt === f.id
                        ? "bg-slate-900 text-white dark:bg-blue-600"
                        : "bg-white text-slate-600 ring-1 ring-slate-200 hover:text-slate-900 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyText(exportText);
                  setExportCopyState(ok ? "ok" : "fail");
                  setTimeout(() => setExportCopyState("idle"), 2000);
                }}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-slate-900 px-2.5 text-[11.5px] font-semibold text-white hover:bg-slate-800 dark:bg-blue-600"
              >
                {exportCopyState === "ok" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                <span>{exportCopyState === "ok" ? "已复制" : exportCopyState === "fail" ? "复制失败" : "复制"}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadExport}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Download className="h-3 w-3" />
                下载
              </button>
              <button type="button" onClick={() => setActiveTool("none")} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {exportFmt === "text"
              ? "纯文本模式已自动剔除所有 API Key，可直接发群。"
              : "含本地保存的 API Key，仅在当前浏览器生成与下载，不会上传或拼入公网链接。"}
          </p>
          <pre className="mt-2 max-h-44 overflow-auto rounded-lg border border-slate-200/90 bg-white p-2.5 font-mono text-[11px] leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
            {exportText}
          </pre>
        </section>
      )}

      {/* Main Managed Charity Stations Table */}
      {filteredVault.length === 0 ? (
        <div className="px-6 py-14 text-center">
          <p className="text-[14px] font-semibold text-slate-800 dark:text-slate-100">
            {vault.length === 0 ? "还没有收进管家的公益站" : "当前筛选下没有匹配的站点"}
          </p>
          <p className="mt-1.5 text-[12.5px] text-slate-500 dark:text-slate-400">
            {vault.length === 0
              ? "去「公益榜」点任意站点的「+ 收进管家」，或点上方「添加公益站」手动录入，就能统一管 Key、签到、测活和打包分享。"
              : "可以切回「全部站点」或清空搜索词查看。"}
          </p>
          <div className="mt-4 flex items-center justify-center gap-2">
            {vault.length === 0 && onOpenDirectory && (
              <button
                type="button"
                onClick={onOpenDirectory}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-slate-900 px-3.5 text-[12px] font-semibold text-white hover:bg-slate-800 dark:bg-blue-600"
              >
                去公益榜挑站
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowAddForm(true)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Plus className="h-3.5 w-3.5" />
              手动添加公益站
            </button>
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200/80 bg-slate-50/75 text-[11.5px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/45 dark:text-slate-400">
                <th className="w-10 py-3 pl-4 pr-1 text-center">
                  <input
                    type="checkbox"
                    aria-label="全选当前列表"
                    checked={
                      filteredVault.length > 0 &&
                      filteredVault.every((v) => selectedDomains.includes(v.domain))
                    }
                    onChange={toggleSelectAll}
                    className="rounded border-slate-300"
                  />
                </th>
                <th className="py-3 px-3">公益站与直达</th>
                <th className="py-3 px-3">API Key 与模型</th>
                <th className="py-3 px-3">签到与连通状态</th>
                <th className="py-3 px-3">备注 / 邀请码</th>
                <th className="py-3 pl-2 pr-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filteredVault.map((entry) => {
                const keys = getAllEntryKeys(entry);
                const firstKey = keys[0];
                const tracked = isCheckinTracked(entry);
                const checkedToday = tracked && entry.lastCheckinDate === today;
                const isSelected = selectedDomains.includes(entry.domain);
                const isAddingKey = addingKeyDom === entry.domain;
                const isEditingNote = editingNoteDom === entry.domain;
                const isProbing = Boolean(probingDom[entry.domain]);
                const lastTest = firstKey?.lastTest ?? entry.lastTest ?? null;
                const baseOrigin = (entry.baseUrl || `https://${entry.domain}`).replace(/\/+$/, "");
                const setupHref = `/setup?baseUrl=${encodeURIComponent(baseOrigin)}&name=${encodeURIComponent(entry.name)}${
                  firstKey?.model || entry.model ? `&model=${encodeURIComponent(firstKey?.model || entry.model || "")}` : ""
                }`;

                return (
                  <tr
                    key={entry.domain}
                    className={`transition-colors hover:bg-slate-50/75 dark:hover:bg-slate-800/35 ${
                      isSelected ? "bg-emerald-50/30 dark:bg-emerald-950/15" : ""
                    }`}
                  >
                    {/* Checkbox */}
                    <td className="py-3.5 pl-4 pr-1 text-center align-top pt-5">
                      <input
                        type="checkbox"
                        aria-label={`选择 ${entry.name}`}
                        checked={isSelected}
                        onChange={() => toggleSelect(entry.domain)}
                        className="rounded border-slate-300"
                      />
                    </td>

                    {/* Col 1: Station Brand + Links */}
                    <td className="py-3.5 px-3 align-top min-w-[210px]">
                      <div className="flex items-start gap-2.5">
                        <StationBrandAvatar
                          name={entry.name}
                          domain={entry.domain}
                          isVerified={Boolean(lastTest?.ok)}
                          size={36}
                        />
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-1.5">
                            <a
                              href={baseOrigin}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="truncate text-[14px] font-bold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                            >
                              {entry.name}
                            </a>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
                            <span className="font-mono truncate max-w-[140px]">{entry.domain}</span>
                            <a
                              href={`${baseOrigin}/token`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 text-blue-600 hover:underline dark:text-blue-400"
                              title="直达令牌页创建或查看 Key"
                            >
                              令牌页
                              <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                            <button
                              type="button"
                              onClick={() => appStore.openMiniBrowser(entry.domain, entry.name)}
                              className="text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                            >
                              站内开窗
                            </button>
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Col 2: API Keys + Inline Quick Paste */}
                    <td className="py-3.5 px-3 align-top min-w-[260px]">
                      <div className="space-y-1.5">
                        {keys.length > 0 ? (
                          keys.map((k) => {
                            const rKey = `${entry.domain}:${k.id}`;
                            const shown = Boolean(revealedKeys[rKey]);
                            const copied = copiedId === rKey;
                            return (
                              <div key={k.id} className="flex items-center gap-1.5 text-[11.5px]">
                                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                                  {shown ? k.apiKey : maskKey(k.apiKey)}
                                </code>
                                {k.groupName && (
                                  <span className="rounded bg-teal-50 px-1.5 py-px text-[10px] font-medium text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                                    {k.groupName}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setRevealedKeys((p) => ({ ...p, [rKey]: !p[rKey] }))}
                                  title={shown ? "隐藏 Key" : "显示完整 Key"}
                                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                                >
                                  {shown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleCopyWithId(rKey, k.apiKey)}
                                  title="复制 API Key"
                                  className="text-slate-400 hover:text-blue-600 dark:hover:text-blue-400"
                                >
                                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                                </button>
                                {k.id !== "primary" && (
                                  <button
                                    type="button"
                                    onClick={() => appStore.removeKeyFromSite(entry.domain, k.id)}
                                    title="删除此 Key"
                                    className="text-slate-300 hover:text-rose-600 dark:text-slate-600"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            );
                          })
                        ) : (
                          <span className="text-[12px] text-slate-400">尚未贴入 API Key</span>
                        )}

                        <div className="flex items-center gap-2 text-[11px]">
                          {(firstKey?.model || entry.model) && (
                            <span className="font-mono text-slate-500 dark:text-slate-400">
                              {firstKey?.model || entry.model}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setAddingKeyDom(isAddingKey ? null : entry.domain);
                              setNewKeyModel(entry.model || "deepseek-v4.1-flash");
                            }}
                            className="inline-flex items-center gap-0.5 font-medium text-blue-600 hover:underline dark:text-blue-400"
                          >
                            <KeyRound className="h-3 w-3" />
                            {isAddingKey ? "取消" : keys.length > 0 ? "+ 添 Key" : "贴入 Key"}
                          </button>
                        </div>

                        {isAddingKey && (
                          <form
                            onSubmit={(e) => handleSaveInlineKey(entry, e)}
                            className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-lg border border-blue-200/80 bg-blue-50/40 p-2 dark:border-blue-800/70 dark:bg-blue-950/25"
                          >
                            <input
                              type="password"
                              required
                              autoFocus
                              value={newKeyVal}
                              onChange={(e) => setNewKeyVal(e.target.value)}
                              placeholder="粘贴 sk-... Key"
                              className="h-7 min-w-[150px] flex-1 rounded border border-slate-200 bg-white px-2 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-900"
                            />
                            <input
                              type="text"
                              value={newKeyGroup}
                              onChange={(e) => setNewKeyGroup(e.target.value)}
                              placeholder="分组（可选）"
                              className="h-7 w-24 rounded border border-slate-200 bg-white px-2 text-[11px] dark:border-slate-700 dark:bg-slate-900"
                            />
                            <input
                              type="text"
                              value={newKeyModel}
                              onChange={(e) => setNewKeyModel(e.target.value)}
                              placeholder="默认模型"
                              className="h-7 w-32 rounded border border-slate-200 bg-white px-2 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-900"
                            />
                            <button
                              type="submit"
                              className="inline-flex h-7 items-center rounded bg-blue-600 px-2.5 text-[11px] font-semibold text-white hover:bg-blue-700"
                            >
                              保存
                            </button>
                          </form>
                        )}
                      </div>
                    </td>

                    {/* Col 3: Check-in Tracker & Live Probe Status */}
                    <td className="py-3.5 px-3 align-top min-w-[185px]">
                      <div className="space-y-1.5">
                        {/* Check-in line */}
                        <div className="flex items-center gap-1.5">
                          {tracked ? (
                            checkedToday ? (
                              <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-emerald-700 dark:text-emerald-400">
                                <CalendarCheck className="h-3.5 w-3.5" />
                                今日已签
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  window.open(baseOrigin, "_blank", "noopener,noreferrer");
                                  appStore.markSiteCheckedIn(entry.domain, today);
                                }}
                                className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11.5px] font-semibold text-amber-800 ring-1 ring-amber-200/90 transition-colors hover:bg-amber-100 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800"
                              >
                                <CalendarCheck className="h-3 w-3" />
                                去签到并打卡
                              </button>
                            )
                          ) : (
                            <button
                              type="button"
                              onClick={() => appStore.toggleCheckinTracking(entry.domain, true)}
                              className="text-[11px] text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                            >
                              + 开启日签提醒
                            </button>
                          )}
                        </div>

                        {/* Live key test status */}
                        <div className="flex items-center gap-2 text-[11px]">
                          {isProbing ? (
                            <span className="inline-flex items-center gap-1 text-blue-600">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              测活中...
                            </span>
                          ) : lastTest ? (
                            <span
                              className={`font-mono font-medium ${
                                lastTest.ok
                                  ? "text-emerald-700 dark:text-emerald-400"
                                  : "text-rose-600 dark:text-rose-400"
                              }`}
                              title={lastTest.error || `最近验证：${lastTest.testedAt}`}
                            >
                              {lastTest.ok ? `✓ ${lastTest.elapsedMs}ms` : `✗ ${lastTest.httpStatus || "失败"}`}
                            </span>
                          ) : (
                            <span className="text-slate-400">未测活</span>
                          )}
                          {keys.length > 0 && !isProbing && (
                            <button
                              type="button"
                              onClick={() => void handleProbeEntry(entry)}
                              className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                            >
                              测活
                            </button>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* Col 4: Editable Note / Invite Code */}
                    <td className="py-3.5 px-3 align-top max-w-[220px]">
                      {isEditingNote ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            appStore.upsertVault({ ...entry, note: editingNoteVal.trim() });
                            setEditingNoteDom(null);
                          }}
                          className="flex items-center gap-1"
                        >
                          <input
                            type="text"
                            autoFocus
                            value={editingNoteVal}
                            onChange={(e) => setEditingNoteVal(e.target.value)}
                            placeholder="邀请码 / 领码备注"
                            className="h-7 w-full rounded border border-blue-300 bg-white px-2 text-[11.5px] dark:border-blue-700 dark:bg-slate-900"
                          />
                          <button type="submit" className="rounded bg-blue-600 px-2 py-1 text-[11px] font-medium text-white">
                            存
                          </button>
                        </form>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNoteDom(entry.domain);
                            setEditingNoteVal(entry.note || "");
                          }}
                          title="点击编辑备注或邀请码"
                          className="group inline-flex max-w-full items-start gap-1 text-left text-[11.5px] text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                        >
                          <span className="line-clamp-2">{entry.note || "添加备注 / 邀请码"}</span>
                          <Pencil className="mt-0.5 h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-70" />
                        </button>
                      )}
                    </td>

                    {/* Col 5: Actions */}
                    <td className="py-3.5 pl-2 pr-4 text-right align-top whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <Link
                          href={setupHref}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                          title="一键生成 Cherry Studio / Claude Code 客户端配置"
                        >
                          <Wrench className="h-3 w-3" />
                          配端
                        </Link>
                        {onOpenInvokePool && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenInvokePool({
                                name: entry.name,
                                baseUrl: baseOrigin,
                                model: firstKey?.model || entry.model || "deepseek-v4.1-flash",
                                protocol: firstKey?.protocol || entry.protocol || "openai",
                              })
                            }
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-blue-50 px-2 text-[11.5px] font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                            title="用此站点在聚合直调池发起防断流对话"
                          >
                            <Zap className="h-3 w-3" />
                            直调
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            appStore.removeVault(entry.domain);
                            setSelectedDomains((prev) => prev.filter((d) => d !== entry.domain));
                          }}
                          title="从公益站管家移除"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
