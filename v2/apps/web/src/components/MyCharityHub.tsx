import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  CalendarCheck,
  Check,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  Grid2x2,
  KeyRound,
  Link2,
  Loader2,
  Monitor,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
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
  type VaultGroupItem,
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
  /** Optional newly added domain to highlight */
  focusDomain?: string | null;
  onClearFocusDomain?: () => void;
  /** Jump to aggregated failover chat tab */
  onOpenInvokePool?: (seed?: {
    name?: string;
    baseUrl?: string;
    model?: string;
    protocol?: "openai" | "anthropic";
  }) => void;
  /** Jump back to charity directory tab */
  onOpenDirectory?: () => void;
}

type HubFilter = "all" | "with_key" | "checkin_todo";
type ExportFormat = "env" | "claude_code" | "new_api_json" | "text";

interface ParsedSnippetSite {
  domain: string;
  baseUrl: string;
  name: string;
  apiKey: string;
  model?: string;
  group?: string;
  note?: string;
}

const MAX_SHARE_ITEMS = 25;
const MAX_SHARE_ENCODED_LEN = 16_000;

/** Hide raw internal batch-crawler/registration machine tags from user-facing notes. */
const INTERNAL_MACHINE_NOTE_RE =
  /^(?:auto_closed[:_][a-z0-9_:-]+|batch_reg[:_][a-z0-9_:-]+|probe_[a-z0-9_:-]+|auto_reg[:_][a-z0-9_:-]+)$/i;

function cleanDisplayNote(raw: string | undefined): string {
  const s = (raw || "").trim();
  if (!s) return "";
  if (INTERNAL_MACHINE_NOTE_RE.test(s)) return "";
  const parts = s
    .split(/\s*[·|]\s*/)
    .map((p) => p.trim())
    .filter((p) => Boolean(p) && !INTERNAL_MACHINE_NOTE_RE.test(p));
  return parts.join(" · ");
}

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
  const trimmed = raw.trim().replace(/[),.;'"`\]>]+$/, "");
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

/**
 * Smart multi-format parser: extracts BaseURL, API Key, Model, Group & Invite Note
 * from messy WeChat/QQ/Linux.do messages, .env blocks, curl commands, JSON, or bare sk- keys.
 */
function parseSmartSnippet(rawText: string, fallbackDomain?: string): ParsedSnippetSite[] {
  const text = rawText.trim();
  if (!text) return [];

  // 1. Try JSON array / object (e.g. exported channels or Cherry Studio config)
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text) as unknown;
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      const out: ParsedSnippetSite[] = [];
      for (const item of arr) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const rawU = String(rec.base_url || rec.baseUrl || rec.url || rec.apiHost || "");
        const u = sanitizePublicUrl(rawU);
        if (!u) continue;
        const apiKey = String(rec.key || rec.apiKey || rec.api_key || rec.token || "").trim();
        const model = String(rec.model || rec.models || "").split(",")[0]?.trim() || undefined;
        const group = String(rec.group || rec.groupName || "").trim() || undefined;
        const name = String(rec.name || "").trim() || u.domain;
        const note = cleanDisplayNote(String(rec.note || ""));
        out.push({ domain: u.domain, baseUrl: u.baseUrl, name, apiKey, model, group, note });
      }
      if (out.length > 0) return out;
    } catch {
      // fall through to regex text parser
    }
  }

  // 2. Regex extraction from arbitrary free-form text / .env / curl / chat posts
  const urls: Array<{ baseUrl: string; domain: string; index: number }> = [];
  const urlRe = /https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?::\d+)?(?:\/[^\s"'`<>]*)?/g;
  let m: RegExpExecArray | null;
  while ((m = urlRe.exec(text)) !== null) {
    const u = sanitizePublicUrl(m[0]);
    if (u && u.domain !== "agentied.work" && !urls.some((x) => x.domain === u.domain)) {
      urls.push({ ...u, index: m.index });
    }
  }

  const keys: Array<{ val: string; index: number }> = [];
  const keyRe = /\b(?:sk|rk|cr|ak)-[A-Za-z0-9_-]{16,160}\b/g;
  while ((m = keyRe.exec(text)) !== null) {
    if (!keys.some((x) => x.val === m![0])) {
      keys.push({ val: m[0], index: m.index });
    }
  }

  const modelMatch =
    text.match(/(?:MODEL|模型)\s*[:=]\s*["']?([a-zA-Z0-9._:/-]{3,64})["']?/i) ||
    text.match(/\b((?:claude|gpt|deepseek|gemini|grok|qwen|glm|kimi|minimax)-[a-zA-Z0-9._-]{2,48})\b/i);
  const detectedModel = modelMatch?.[1]?.trim();

  const groupMatch = text.match(/(?:分组|group)\s*[:=：]\s*["'\[【]?([^\s"'\]】,，|]{1,32})["'\]】]?/i);
  const detectedGroup = groupMatch?.[1]?.trim();

  const inviteMatch = text.match(/(?:邀请码|兑换码|口令|aff)\s*[:=：]?\s*([A-Za-z0-9_-]{3,28})/i);
  const detectedNote = inviteMatch ? `邀请/口令：${inviteMatch[1]}` : undefined;

  if (urls.length === 0 && keys.length > 0 && fallbackDomain) {
    const fb = sanitizePublicUrl(fallbackDomain);
    if (fb) {
      return [
        {
          domain: fb.domain,
          baseUrl: fb.baseUrl,
          name: fb.domain,
          apiKey: keys[0]!.val,
          model: detectedModel,
          group: detectedGroup,
          note: detectedNote,
        },
      ];
    }
  }

  if (urls.length === 0) return [];

  // Pair each URL with its nearest key (or sequential match when counts align)
  return urls.map((u, idx) => {
    let matchedKey = "";
    if (keys.length === urls.length) {
      matchedKey = keys[idx]?.val || "";
    } else if (keys.length > 0) {
      let bestDist = Infinity;
      for (const k of keys) {
        const dist = Math.abs(k.index - u.index);
        if (dist < bestDist) {
          bestDist = dist;
          matchedKey = k.val;
        }
      }
    }
    return {
      domain: u.domain,
      baseUrl: u.baseUrl,
      name: u.domain,
      apiKey: matchedKey,
      model: detectedModel,
      group: detectedGroup,
      note: detectedNote,
    };
  });
}

export function encodeSharedCharityPack(pack: SharedCharityPack): string {
  const cleanItems: SharedCharityItem[] = [];
  for (const it of pack.items.slice(0, MAX_SHARE_ITEMS)) {
    const parsed = sanitizePublicUrl(it.u);
    if (!parsed) continue;
    const note = cleanDisplayNote(it.d);
    cleanItems.push({
      n: (it.n || parsed.domain).trim().slice(0, 40),
      u: parsed.baseUrl,
      ...(it.m?.trim() ? { m: it.m.trim().slice(0, 64) } : {}),
      ...(it.g?.trim() ? { g: it.g.trim().slice(0, 40) } : {}),
      ...(note ? { d: scrubKeyLikeTokens(note).slice(0, 120) } : {}),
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
      const note = typeof item.d === "string" ? cleanDisplayNote(item.d) : "";
      items.push({
        n: typeof item.n === "string" && item.n.trim() ? item.n.trim().slice(0, 40) : parsed.domain,
        u: parsed.baseUrl,
        m: typeof item.m === "string" && item.m.trim() ? item.m.trim().slice(0, 64) : undefined,
        g: typeof item.g === "string" && item.g.trim() ? item.g.trim().slice(0, 40) : undefined,
        d: note ? scrubKeyLikeTokens(note).slice(0, 120) : undefined,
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
        const note = cleanDisplayNote(e.note);
        return [
          `# ${idx + 1}. ${e.name} (${e.domain})${note ? ` — ${note}` : ""}`,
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
        note: cleanDisplayNote(e.note),
      };
    });
    return JSON.stringify(channels, null, 2);
  }

  return entries
    .map((e, idx) => {
      const keys = getAllEntryKeys(e);
      const model = keys[0]?.model || e.model;
      const group = keys[0]?.groupName;
      const note = cleanDisplayNote(e.note);
      const parts = [
        `${idx + 1}. ${e.name} — ${e.baseUrl}`,
        model ? `模型：${model}` : "",
        group ? `分组：${group}` : "",
        isCheckinTracked(e) ? "支持每日签到" : "",
        note ? `备注：${scrubKeyLikeTokens(note)}` : "",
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
  const { vault, authToken, authUnlocked, companionExtVersion, compare } = useAppStore();
  const today = getLocalDateStr();
  const hasCompanion = Boolean(companionExtVersion);

  const [filter, setFilter] = useState<HubFilter>("all");
  const [search, setSearch] = useState("");
  const [selectedDomains, setSelectedDomains] = useState<string[]>([]);

  // Active utility panel ("none" | "smart_paste" | "share" | "export")
  const [activeTool, setActiveTool] = useState<"none" | "smart_paste" | "share" | "export">("none");
  const [smartPasteInput, setSmartPasteInput] = useState("");
  const [smartNotice, setSmartNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Per-row quick single-input smart key paste & note edit & reveal
  const [quickKeyDom, setQuickKeyDom] = useState<string | null>(focusDomain || null);
  const [quickKeyText, setQuickKeyText] = useState("");
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [editingNoteDom, setEditingNoteDom] = useState<string | null>(null);
  const [editingNoteVal, setEditingNoteVal] = useState("");

  // Companion live account sync state per domain
  const [syncingDom, setSyncingDom] = useState<Record<string, boolean>>({});
  const [dockShareCopied, setDockShareCopied] = useState(false);
  const batchSyncRef = useRef<{
    batchId: string;
    total: number;
    done: number;
    keys: number;
    syncedSites: number;
    unauthDomains: string[];
  } | null>(null);

  // Share & Export controls
  const [shareTitle, setShareTitle] = useState("我自用的免费公益站清单");
  const [shareCopyState, setShareCopyState] = useState<"idle" | "link" | "text" | "fail">("idle");
  const [exportFmt, setExportFmt] = useState<ExportFormat>("env");
  const [exportCopyState, setExportCopyState] = useState<"idle" | "ok" | "fail">("idle");

  // Batch & single live probe state
  const [probingDom, setProbingDom] = useState<Record<string, boolean>>({});
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);

  const showToast = (text: string, ok = true) => {
    setSmartNotice({ ok, text });
    window.setTimeout(() => {
      setSmartNotice((cur) => (cur?.text === text ? null : cur));
    }, 4500);
  };

  useEffect(() => {
    if (focusDomain) {
      setQuickKeyDom(focusDomain.trim().toLowerCase());
    }
  }, [focusDomain]);

  // Ping companion extension on mount & listen for direct account/token sync results
  useEffect(() => {
    if (typeof window === "undefined") return;
    window.postMessage({ type: "RELAYPRICE_COMPANION_PING" }, window.location.origin);

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "RELAYPRICE_COMPANION_READY") {
        const ver = typeof msg.version === "string" && msg.version.trim() ? msg.version.trim() : "1.0.0";
        appStore.setCompanionExtVersion(ver);
        return;
      }

      if (msg.type === "RELAYPRICE_SYNC_ACCOUNT_RESULT") {
        const reqId = typeof msg.requestId === "string" ? msg.requestId : "";
        if (!reqId.startsWith("charity-hub-sync-")) return;
        const isBatch = reqId.startsWith("charity-hub-sync-batch-");
        const dom = typeof msg.domain === "string" ? msg.domain.trim().toLowerCase() : "";
        if (!dom) return;
        setSyncingDom((prev) => ({ ...prev, [dom]: false }));

        if (!msg.ok || !msg.loggedIn) {
          if (isBatch && batchSyncRef.current && reqId.includes(batchSyncRef.current.batchId)) {
            const st = batchSyncRef.current;
            st.done += 1;
            if (!st.unauthDomains.includes(dom)) st.unauthDomains.push(dom);
            showToast(
              `批量抓取进度 ${st.done}/${st.total}：已同步 ${st.syncedSites} 站（${st.keys} 把 Key），${st.unauthDomains.length} 站未登录可点「同屏开窗」`,
              st.syncedSites > 0,
            );
            return;
          }
          const entry = appStore.getSnapshot().vault.find((v) => v.domain === dom);
          showToast("当前站点未登录，已为你打开站内小窗，登录后伴侣会自动抓取 Key 与余额", false);
          appStore.openMiniBrowser(dom, entry?.name || dom);
          return;
        }

        const snap = appStore.getSnapshot();
        const prev = snap.vault.find((v) => v.domain === dom);
        const tokensRaw = Array.isArray(msg.tokens) ? (msg.tokens as Array<Record<string, unknown>>) : [];
        const groupsRaw = Array.isArray(msg.groups) ? (msg.groups as Array<Record<string, unknown>>) : [];
        const balStr =
          typeof msg.balanceText === "string" && msg.balanceText.trim()
            ? msg.balanceText.trim()
            : typeof msg.quotaUsd === "number" && Number.isFinite(msg.quotaUsd)
              ? `$${msg.quotaUsd.toFixed(2)}`
              : undefined;

        const parsedGroups: VaultGroupItem[] = groupsRaw
          .map((g) => ({
            name: String(g.name || g.group || "").trim(),
            ratio: typeof g.ratio === "number" && Number.isFinite(g.ratio) ? g.ratio : null,
            desc: typeof g.desc === "string" ? g.desc.trim() : undefined,
          }))
          .filter((g) => Boolean(g.name));

        let importedKeys = 0;
        for (const t of tokensRaw) {
          const rawK = String(t.key || t.token || "").trim();
          if (!rawK || rawK.includes("*") || rawK.length < 12) continue;
          const kVal = rawK.startsWith("sk-") ? rawK : `sk-${rawK}`;
          const tName = String(t.name || "").trim() || "自动同步 Key";
          const tGroup = String(t.group || "").trim() || undefined;
          appStore.addKeyToSite(dom, prev?.name || dom, {
            label: tName,
            apiKey: kVal,
            groupName: tGroup,
            model: prev?.model || "deepseek-v4.1-flash",
            protocol: prev?.protocol || "openai",
          });
          importedKeys += 1;
        }

        if (balStr || parsedGroups.length > 0) {
          const latest = appStore.getSnapshot().vault.find((v) => v.domain === dom);
          if (latest) {
            appStore.upsertVault({
              ...latest,
              ...(balStr ? { balanceNote: balStr } : {}),
              ...(parsedGroups.length > 0 ? { usableGroups: parsedGroups } : {}),
            });
          }
        }

        if (isBatch && batchSyncRef.current && reqId.includes(batchSyncRef.current.batchId)) {
          const st = batchSyncRef.current;
          st.done += 1;
          st.syncedSites += 1;
          st.keys += importedKeys;
          showToast(
            `批量抓取进度 ${st.done}/${st.total}：已同步 ${st.syncedSites} 站（收录 ${st.keys} 把 Key）${st.unauthDomains.length > 0 ? `，${st.unauthDomains.length} 站未登录` : ""}`,
            true,
          );
          return;
        }

        showToast(
          importedKeys > 0
            ? `已自动同步 ${dom}：收录 ${importedKeys} 把 Key${balStr ? ` · 余额 ${balStr}` : ""}`
            : `已读取 ${dom} 登录态${balStr ? `（余额 ${balStr}）` : ""}，站内点建 Key 后会自动入库`,
          true,
        );
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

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

  const pendingCheckinSites = useMemo(
    () => vault.filter((v) => isCheckinTracked(v) && v.lastCheckinDate !== today),
    [vault, today],
  );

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
        cleanDisplayNote(entry.note),
        entry.model,
        entry.balanceNote,
        ...keys.map((k) => `${k.label} ${k.groupName || ""} ${k.model || ""}`),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(kw);
    });
  }, [vault, filter, search, today]);

  const selectedEntries = useMemo(() => {
    if (selectedDomains.length === 0) return [] as VaultEntry[];
    const byDom = new Map(vault.map((v) => [v.domain, v] as const));
    const list: VaultEntry[] = [];
    for (const dom of selectedDomains) {
      const hit = byDom.get(dom);
      if (hit) list.push(hit);
    }
    return list;
  }, [selectedDomains, vault]);

  const selectedWithKeyCount = useMemo(
    () => selectedEntries.filter((e) => getAllEntryKeys(e).length > 0).length,
    [selectedEntries],
  );

  const selectedSyncingCount = useMemo(
    () => selectedEntries.filter((e) => Boolean(syncingDom[e.domain])).length,
    [selectedEntries, syncingDom],
  );

  const targetEntries = useMemo(() => {
    if (selectedEntries.length > 0) return selectedEntries;
    return filteredVault.length > 0 ? filteredVault : vault;
  }, [selectedEntries, vault, filteredVault]);

  const parsedPreview = useMemo(
    () => parseSmartSnippet(smartPasteInput),
    [smartPasteInput],
  );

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
          d: cleanDisplayNote(e.note),
          c: isCheckinTracked(e),
        };
      }),
    };
    const encoded = encodeSharedCharityPack(pack);
    const origin =
      typeof window !== "undefined" && window.location.origin ? window.location.origin : "https://agentied.work";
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

  /** Commit parsed snippet sites into vault + E2EE mirror. */
  const commitParsedSites = (sites: ParsedSnippetSite[]) => {
    if (sites.length === 0) {
      showToast("未识别到有效网址或 API Key，请贴入含 https:// 或 sk-... 的任意配置/消息文本", false);
      return;
    }
    let keyCount = 0;
    for (const s of sites) {
      const existing = vault.find((v) => v.domain === s.domain);
      const model = s.model || existing?.model || "deepseek-v4.1-flash";
      const protocol: "openai" | "anthropic" = model.toLowerCase().includes("claude") ? "anthropic" : "openai";
      const note = s.note || cleanDisplayNote(existing?.note) || "公益免费站";

      appStore.upsertVault({
        domain: s.domain,
        name: existing?.name || s.name || s.domain,
        baseUrl: existing?.baseUrl || s.baseUrl,
        apiKey: s.apiKey || existing?.apiKey || "",
        note,
        model,
        protocol,
        tag: existing?.tag || "免费试",
        status: s.apiKey || existing?.apiKey ? "using" : existing?.status || "registered",
        checkinSupported: existing?.checkinSupported ?? true,
      });

      if (s.apiKey) {
        appStore.addKeyToSite(s.domain, existing?.name || s.name || s.domain, {
          label: s.group ? `${s.group} Key` : "自动识别 Key",
          apiKey: s.apiKey,
          groupName: s.group,
          model,
          protocol,
        });
        keyCount += 1;
      }

      if (authToken && authUnlocked) {
        void saveEncryptedSiteBundle(
          s.domain,
          { domain: s.domain, apiKey: s.apiKey || existing?.apiKey || undefined, notes: note },
          authToken,
        );
      }
    }
    showToast(
      `已自动收录 ${sites.length} 家公益站${keyCount > 0 ? `（含 ${keyCount} 把 API Key）` : ""}`,
      true,
    );
    setSmartPasteInput("");
    setActiveTool("none");
  };

  /** One-click read OS clipboard and auto-capture BaseURL + API Key + Model! */
  const handleClipboardAutoCapture = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.readText) {
      setActiveTool("smart_paste");
      showToast("浏览器未开放剪贴板读取，请在下方框内 Ctrl+V 粘贴任意文本即可自动识别", false);
      return;
    }
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      if (!clip) {
        setActiveTool("smart_paste");
        showToast("剪贴板为空，可直接在下方粘贴含网址和 Key 的任意文本", false);
        return;
      }
      const parsed = parseSmartSnippet(clip);
      if (parsed.length > 0) {
        commitParsedSites(parsed);
      } else {
        setSmartPasteInput(clip);
        setActiveTool("smart_paste");
        showToast("已读入剪贴板内容，请补充网址（https://...）即可自动入库", false);
      }
    } catch {
      setActiveTool("smart_paste");
      showToast("请允许剪贴板权限，或直接在下方 Ctrl+V 粘贴自动识别", false);
    }
  };

  /** Open up to 4 selected sites (or unchecked charity sites) in ONE in-site multi-window grid! */
  const openSitesInWorkspace = (sites: VaultEntry[]) => {
    if (sites.length === 0) return;
    if (sites.length === 1) {
      const s = sites[0]!;
      appStore.openMiniBrowser(s.domain, s.name || s.domain);
      return;
    }
    const batch = sites.slice(0, 4);
    appStore.openMultiWorkspace(
      batch.map((v) => ({ domain: v.domain, name: v.name || v.domain })),
      batch.length >= 3 ? "grid4" : "split2",
    );
    if (sites.length > 4) {
      showToast(`已同屏打开前 4 家选中站点（单次最多 4 窗并排）`, true);
    }
  };

  const handleBatchInSiteCheckin = () => {
    const queue =
      selectedEntries.length > 0
        ? selectedEntries
        : pendingCheckinSites.length > 0
          ? pendingCheckinSites
          : filteredVault.slice(0, 4);
    openSitesInWorkspace(queue);
  };

  /** Batch companion sync for all checked stations (keys + balance + groups). */
  const handleBatchAutoSyncSelected = () => {
    if (selectedEntries.length === 0) return;
    if (!hasCompanion) {
      openSitesInWorkspace(selectedEntries);
      showToast("未检测到浏览器伴侣，已为你同屏打开选中站点；装伴侣后可一键后台自动抓 Key 与余额", false);
      return;
    }
    const batchId = String(Date.now());
    batchSyncRef.current = {
      batchId,
      total: selectedEntries.length,
      done: 0,
      keys: 0,
      syncedSites: 0,
      unauthDomains: [],
    };
    const nextSyncing: Record<string, boolean> = {};
    for (const entry of selectedEntries) {
      nextSyncing[entry.domain] = true;
    }
    setSyncingDom((prev) => ({ ...prev, ...nextSyncing }));

    selectedEntries.forEach((entry, idx) => {
      window.setTimeout(() => {
        window.postMessage(
          {
            type: "RELAYPRICE_SYNC_ACCOUNT_REQUEST",
            requestId: `charity-hub-sync-batch-${batchId}-${entry.domain}`,
            targetOrigin: (entry.baseUrl || `https://${entry.domain}`).replace(/\/+$/, ""),
            domain: entry.domain,
            revealMasked: true,
          },
          window.location.origin,
        );
      }, idx * 180);
    });

    const domainsToClear = selectedEntries.map((e) => e.domain);
    window.setTimeout(() => {
      setSyncingDom((prev) => {
        let changed = false;
        const copy = { ...prev };
        for (const d of domainsToClear) {
          if (copy[d]) {
            copy[d] = false;
            changed = true;
          }
        }
        return changed ? copy : prev;
      });
    }, 10000);
  };

  /** Mark all selected stations checked-in today in one click. */
  const handleBatchMarkCheckedIn = () => {
    if (selectedEntries.length === 0) return;
    for (const entry of selectedEntries) {
      appStore.markSiteCheckedIn(entry.domain, today);
    }
    showToast(`已为 ${selectedEntries.length} 家选中公益站完成今日签到打卡`, true);
  };

  /** Copy zero-key share link specifically for the checked stations right from the floating dock. */
  const handleDockQuickShare = async () => {
    if (!shareUrl) return;
    const ok = await copyText(shareUrl);
    if (ok) {
      setDockShareCopied(true);
      showToast(`已复制 ${selectedEntries.length} 家选中公益站的无密分享链接（自动隐藏全部 Key）`, true);
      window.setTimeout(() => setDockShareCopied(false), 2000);
    } else {
      setActiveTool("share");
    }
  };

  /** Trigger companion extension live auto-sync for a station (reads Keys + Balance + Groups). */
  const handleAutoSyncFromStation = (entry: VaultEntry) => {
    if (!hasCompanion) {
      // Open in-site MiniBrowser directly so user can sign in / create Key right inside the site!
      appStore.openMiniBrowser(entry.domain, entry.name || entry.domain);
      return;
    }
    setSyncingDom((prev) => ({ ...prev, [entry.domain]: true }));
    window.postMessage(
      {
        type: "RELAYPRICE_SYNC_ACCOUNT_REQUEST",
        requestId: `charity-hub-sync-${entry.domain}-${Date.now()}`,
        targetOrigin: (entry.baseUrl || `https://${entry.domain}`).replace(/\/+$/, ""),
        domain: entry.domain,
        revealMasked: true,
      },
      window.location.origin,
    );
    window.setTimeout(() => {
      setSyncingDom((prev) => (prev[entry.domain] ? { ...prev, [entry.domain]: false } : prev));
    }, 8000);
  };

  /** Smart 1-input inline key paste (accepts raw sk- key OR full snippet with BaseURL + Key + Model). */
  const handleQuickSmartKeySave = (entry: VaultEntry, e: FormEvent) => {
    e.preventDefault();
    const raw = quickKeyText.trim();
    if (!raw) return;
    const parsed = parseSmartSnippet(raw, entry.baseUrl || entry.domain);
    const hit = parsed[0];
    const finalKey = hit?.apiKey || raw;
    const finalModel = hit?.model || entry.model || "deepseek-v4.1-flash";
    const finalGroup = hit?.group;
    const protocol: "openai" | "anthropic" = finalModel.toLowerCase().includes("claude") ? "anthropic" : "openai";

    appStore.addKeyToSite(entry.domain, entry.name, {
      label: finalGroup ? `${finalGroup} Key` : `Key #${getAllEntryKeys(entry).length + 1}`,
      apiKey: finalKey,
      groupName: finalGroup,
      model: finalModel,
      protocol,
    });
    setQuickKeyText("");
    setQuickKeyDom(null);
    onClearFocusDomain?.();
    showToast(`已收录 ${entry.name} 的 API Key`, true);
  };

  const handleProbeEntry = async (entry: VaultEntry) => {
    const firstKey = getAllEntryKeys(entry)[0];
    if (!firstKey) return;
    setProbingDom((prev) => ({ ...prev, [entry.domain]: true }));
    try {
      const model = firstKey.model || entry.model || "deepseek-v4.1-flash";
      const protocol =
        firstKey.protocol || entry.protocol || (model.toLowerCase().includes("claude") ? "anthropic" : "openai");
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
        note:
          cleanDisplayNote(existing?.note) ||
          [it.g ? `分组：${it.g}` : "", it.d || ""].filter(Boolean).join(" · ") ||
          "来自好友分享合集",
        tag: existing?.tag || "免费试",
        status: existing?.status || "registered",
        checkinSupported: existing?.checkinSupported ?? Boolean(it.c),
      });
      added += 1;
    }
    showToast(`已成功导入 ${added} 家公益站到你的管家（不含任何他人密钥）`, true);
    onDismissIncomingPack?.();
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
    <div className={`min-w-0 ${selectedEntries.length > 0 ? "pb-20" : ""}`}>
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
                仅含站点地址、推荐免费模型、分组与公开备注（不含任何 API Key），导入后即可一键 4 窗站内签到与自动抓 Key。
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

      {/* Companion Auto-Capture & Quick Automation Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-50/75 px-4 py-2.5 text-[12px] dark:border-slate-800 dark:bg-slate-950/50">
        <div className="flex flex-wrap items-center gap-2">
          {hasCompanion ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              伴侣 v{companionExtVersion} 已连接 · 站内开窗自动填密 / 抓 Key / 读余额
            </span>
          ) : (
            <button
              type="button"
              onClick={() => appStore.setExtInstallModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-blue-700 ring-1 ring-blue-200/80 transition-colors hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800/70"
            >
              <PlugZap className="h-3.5 w-3.5" />
              <span>装浏览器伴侣：站内免切页 4 窗签到 + 自动抓 Key / 余额</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleBatchInSiteCheckin}
            disabled={vault.length === 0}
            title="直接在站内同屏打开最多 4 家公益站并行签到、填密与抓 Key"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Grid2x2 className="h-3.5 w-3.5" />
            <span>
              {pendingCheckinSites.length > 0
                ? `一键 ${Math.min(4, pendingCheckinSites.length)} 窗站内签到`
                : "一键 4 窗站内开窗"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleClipboardAutoCapture()}
            title="自动读取剪贴板里的网址、sk- 密钥、模型和邀请码，一键识别入库"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-slate-900 px-3 text-[12px] font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500"
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            <span>剪贴板一键识别收录</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTool((cur) => (cur === "smart_paste" ? "none" : "smart_paste"))}
            className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[12px] font-medium transition-colors ${
              activeTool === "smart_paste"
                ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            <span>智能粘贴 / 批量录入</span>
          </button>
        </div>
      </div>

      {/* Transient Feedback Banner */}
      {smartNotice && (
        <div
          className={`flex items-center justify-between border-b px-4 py-2 text-[12px] font-medium ${
            smartNotice.ok
              ? "border-emerald-200/70 bg-emerald-50/70 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-300"
              : "border-amber-200/80 bg-amber-50/70 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-300"
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            {smartNotice.ok ? <Check className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
            {smartNotice.text}
          </span>
          <button type="button" onClick={() => setSmartNotice(null)} className="opacity-70 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Secondary Toolbar: Filter Pills + Search + Probe / Share / Export */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200/80 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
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
            onClick={() => void handleBatchProbe()}
            disabled={stats.withKey === 0 || Boolean(batchProgress)}
            title="使用你已保存的 API Key 依次验证连通性与响应耗时"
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
            onClick={() => setActiveTool((cur) => (cur === "share" ? "none" : "share"))}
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
            onClick={() => setActiveTool((cur) => (cur === "export" ? "none" : "export"))}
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

      {/* Smart Paste Omnibox (Auto-parses BaseURL + API Key + Model + Group + Batch JSON / Chat posts) */}
      {activeTool === "smart_paste" && (
        <section className="border-b border-blue-200/80 bg-blue-50/35 px-4 py-3.5 dark:border-blue-900/60 dark:bg-blue-950/20">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                智能识别收录：随便粘贴群消息 / .env / curl / New API JSON，自动拆出 BaseURL、Key 与模型
              </span>
            </div>
            <button type="button" onClick={() => setActiveTool("none")} className="text-slate-400 hover:text-slate-700">
              <X className="h-4 w-4" />
            </button>
          </div>
          <textarea
            rows={3}
            value={smartPasteInput}
            onChange={(e) => setSmartPasteInput(e.target.value)}
            placeholder={"直接粘贴任意内容，支持一次导入多家站，例如：\nhttps://free.example.com  sk-xxxxxxxxxxxx  模型 deepseek-v4.1-flash  分组 公益组"}
            className="w-full rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-[12px] text-slate-800 placeholder:text-slate-400 focus:border-blue-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
              {parsedPreview.length > 0 ? (
                <>
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                    已自动识别 {parsedPreview.length} 家站点：
                  </span>
                  {parsedPreview.slice(0, 5).map((p) => (
                    <span
                      key={p.domain}
                      className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700 ring-1 ring-emerald-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-emerald-800"
                    >
                      <span>{p.domain}</span>
                      {p.apiKey && <span className="text-emerald-600">·含Key</span>}
                      {p.model && <span className="text-slate-400">·{p.model}</span>}
                    </span>
                  ))}
                </>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">
                  密钥仅存在本地浏览器及你的端到端加密保险箱，不会明文上传。
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={parsedPreview.length === 0}
              onClick={() => commitParsedSites(parsedPreview)}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-3.5 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Check className="h-3.5 w-3.5" />
              <span>一键收录{parsedPreview.length > 0 ? ` (${parsedPreview.length})` : ""}</span>
            </button>
          </div>
        </section>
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
            好友打开链接可直接预览你整理的站点、免费模型、0 倍率分组与备注，并一键导入到他的公益站管家。
            {selectedDomains.length > 0
              ? `当前已勾选 ${selectedDomains.length} 家。`
              : "可在下方勾选指定站点，未勾选时默认打包当前列表。"}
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
              ? "去「公益榜」点「+ 收管家」，或者复制任意群里的公益站信息点「剪贴板一键识别收录」，就能站内开窗签到、自动抓 Key 并打包分享。"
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
              onClick={() => void handleClipboardAutoCapture()}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 text-[12px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <ClipboardPaste className="h-3.5 w-3.5" />
              剪贴板一键识别收录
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
                <th className="py-3 px-3">公益站 · 余额</th>
                <th className="py-3 px-3">API Key · 自动抓取</th>
                <th className="py-3 px-3">站内签到 · 测活</th>
                <th className="py-3 px-3">备注 / 分组</th>
                <th className="py-3 pl-2 pr-4 text-right">站内操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filteredVault.map((entry) => {
                const keys = getAllEntryKeys(entry);
                const firstKey = keys[0];
                const tracked = isCheckinTracked(entry);
                const checkedToday = tracked && entry.lastCheckinDate === today;
                const isSelected = selectedDomains.includes(entry.domain);
                const isQuickKeyOpen = quickKeyDom === entry.domain;
                const isEditingNote = editingNoteDom === entry.domain;
                const isProbing = Boolean(probingDom[entry.domain]);
                const isSyncing = Boolean(syncingDom[entry.domain]);
                const lastTest = firstKey?.lastTest ?? entry.lastTest ?? null;
                const baseOrigin = (entry.baseUrl || `https://${entry.domain}`).replace(/\/+$/, "");
                const displayNote = cleanDisplayNote(entry.note);
                const groupHint =
                  firstKey?.groupName ||
                  entry.usableGroups?.[0]?.name ||
                  "";

                return (
                  <tr
                    key={entry.domain}
                    className={`transition-colors hover:bg-slate-50/75 dark:hover:bg-slate-800/35 ${
                      isSelected ? "bg-emerald-50/30 dark:bg-emerald-950/15" : ""
                    }`}
                  >
                    {/* Checkbox */}
                    <td className="py-4 pl-4 pr-1 text-center align-top pt-5">
                      <input
                        type="checkbox"
                        aria-label={`选择 ${entry.name}`}
                        checked={isSelected}
                        onChange={() => toggleSelect(entry.domain)}
                        className="rounded border-slate-300"
                      />
                    </td>

                    {/* Col 1: Brand + Balance + In-Site Window Launch */}
                    <td className="py-4 px-3 align-top min-w-[220px]">
                      <div className="flex items-start gap-2.5">
                        <StationBrandAvatar
                          name={entry.name}
                          domain={entry.domain}
                          isVerified={Boolean(lastTest?.ok)}
                          size={36}
                        />
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => appStore.openMiniBrowser(entry.domain, entry.name)}
                              className="truncate text-left text-[14px] font-bold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                              title="在站内小窗中打开此公益站（支持自动填密与自动抓 Key）"
                            >
                              {entry.name}
                            </button>
                            {entry.balanceNote && (
                              <span className="shrink-0 rounded bg-emerald-50 px-1.5 py-px font-mono text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                {entry.balanceNote}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-slate-400">
                            <span className="font-mono truncate max-w-[140px]">{entry.domain}</span>
                            <button
                              type="button"
                              onClick={() => handleAutoSyncFromStation(entry)}
                              disabled={isSyncing}
                              title={
                                hasCompanion
                                  ? "用伴侣扩展直接从该站登录态同步 Key、余额与分组"
                                  : "站内开窗登录并自动抓取 Key"
                              }
                              className="inline-flex shrink-0 items-center gap-0.5 font-medium text-blue-600 hover:underline disabled:opacity-50 dark:text-blue-400"
                            >
                              <RefreshCw className={`h-2.5 w-2.5 ${isSyncing ? "animate-spin" : ""}`} />
                              <span>{isSyncing ? "同步中" : hasCompanion ? "自动同步" : "站内开窗"}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Col 2: API Keys + Auto-Grab + 1-Input Smart Paste */}
                    <td className="py-4 px-3 align-top min-w-[260px]">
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
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleAutoSyncFromStation(entry)}
                              disabled={isSyncing}
                              className="inline-flex h-6 items-center gap-1 rounded-md bg-blue-50 px-2 text-[11px] font-semibold text-blue-700 transition-colors hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                            >
                              <Monitor className="h-3 w-3" />
                              <span>{hasCompanion ? "自动抓 Key" : "开窗自动抓 Key"}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setQuickKeyDom(isQuickKeyOpen ? null : entry.domain)}
                              className="inline-flex h-6 items-center gap-0.5 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                            >
                              <KeyRound className="h-3 w-3" />
                              <span>{isQuickKeyOpen ? "收起" : "粘贴 Key"}</span>
                            </button>
                          </div>
                        )}

                        {keys.length > 0 && (
                          <div className="flex items-center gap-2 text-[11px] text-slate-400">
                            <span className="font-mono truncate max-w-[150px]">{firstKey?.model || entry.model}</span>
                            <button
                              type="button"
                              onClick={() => setQuickKeyDom(isQuickKeyOpen ? null : entry.domain)}
                              className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                            >
                              {isQuickKeyOpen ? "收起" : "+ 添 Key"}
                            </button>
                          </div>
                        )}

                        {isQuickKeyOpen && (
                          <form
                            onSubmit={(e) => handleQuickSmartKeySave(entry, e)}
                            className="flex items-center gap-1.5 pt-0.5"
                          >
                            <input
                              type="text"
                              required
                              autoFocus
                              value={quickKeyText}
                              onChange={(e) => setQuickKeyText(e.target.value)}
                              placeholder="贴入 sk-... 或整段配置，回车自动识别"
                              className="h-7 min-w-[180px] flex-1 rounded-md border border-blue-300 bg-white px-2 font-mono text-[11px] focus:outline-none dark:border-blue-700 dark:bg-slate-900"
                            />
                            <button
                              type="submit"
                              className="inline-flex h-7 shrink-0 items-center rounded-md bg-blue-600 px-2.5 text-[11px] font-semibold text-white hover:bg-blue-700"
                            >
                              收录
                            </button>
                          </form>
                        )}
                      </div>
                    </td>

                    {/* Col 3: In-Site Check-in + Deep Key Tester */}
                    <td className="py-4 px-3 align-top min-w-[195px]">
                      <div className="space-y-1.5">
                        {/* In-Site Check-in Action (NO external window.open jump!) */}
                        <div className="flex items-center gap-1.5">
                          {checkedToday ? (
                            <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-emerald-700 dark:text-emerald-400">
                              <CalendarCheck className="h-3.5 w-3.5" />
                              今日已签
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => appStore.openMiniBrowser(entry.domain, entry.name)}
                                className="inline-flex h-6 items-center gap-1 rounded-md bg-amber-50 px-2 text-[11.5px] font-semibold text-amber-800 ring-1 ring-amber-200/90 transition-colors hover:bg-amber-100 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800"
                                title="在站内小窗直接打开此站完成签到（自动填密不丢状态）"
                              >
                                <CalendarCheck className="h-3 w-3" />
                                <span>开窗签到</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => appStore.markSiteCheckedIn(entry.domain, today)}
                                title="已签完，标记今日已签"
                                className="text-[11px] font-medium text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400"
                              >
                                打卡✓
                              </button>
                            </>
                          )}
                        </div>

                        {/* Live Probe + Deep KeyTesterDrawer Trigger */}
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
                              快测
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              appStore.openKeyTester(entry.domain, entry.name, baseOrigin, {
                                model: firstKey?.model || entry.model || "deepseek-v4.1-flash",
                                group: groupHint || undefined,
                                protocol: firstKey?.protocol || entry.protocol || "openai",
                              })
                            }
                            className="inline-flex items-center gap-0.5 text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400"
                            title="打开 4 项深度验真抽屉（首字 / 工具 / 缓存 / 防降智）"
                          >
                            <FlaskConical className="h-3 w-3" />
                            <span>深度测</span>
                          </button>
                        </div>
                      </div>
                    </td>

                    {/* Col 4: Clean Human Note / Group (Internal machine strings filtered out!) */}
                    <td className="py-4 px-3 align-top max-w-[220px]">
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
                            placeholder="邀请码 / 0倍率分组备注"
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
                            setEditingNoteVal(displayNote);
                          }}
                          title="点击编辑备注或邀请码"
                          className="group inline-flex max-w-full items-start gap-1 text-left text-[11.5px] text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                        >
                          <span className="line-clamp-2">
                            {displayNote || (groupHint ? `分组：${groupHint}` : "添加备注 / 邀请码")}
                          </span>
                          <Pencil className="mt-0.5 h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-70" />
                        </button>
                      )}
                    </td>

                    {/* Col 5: Stay-in-Page Native Actions (ClientConfigModal + Invoke Pool + Delete) */}
                    <td className="py-4 pl-2 pr-4 text-right align-top whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            appStore.openConfigGenerator({
                              name: entry.name,
                              baseUrl: baseOrigin,
                              apiKey: firstKey?.apiKey || "",
                              model: firstKey?.model || entry.model || "deepseek-v4.1-flash",
                              group: groupHint || undefined,
                              protocol: firstKey?.protocol || entry.protocol || "openai",
                            })
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                          title="留在当前页打开 10 秒配端弹窗（Cherry Studio / Claude Code / Codex / Cursor）"
                        >
                          <Wrench className="h-3 w-3" />
                          配端
                        </button>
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

      {/* Floating Multi-Select Dock (same visual language & interaction as 选站 Floating Compare Basket) */}
      {selectedEntries.length > 0 && (
        <div
          className={`fixed inset-x-2.5 z-40 pb-safe sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 sm:pb-0 ${
            compare.length > 0 ? "bottom-[72px] sm:bottom-[76px]" : "bottom-2.5 sm:bottom-4"
          }`}
        >
          {smartNotice && (
            <div className="mb-2 flex justify-center">
              <div
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11.5px] font-medium shadow-md backdrop-blur-md ${
                  smartNotice.ok
                    ? "border-emerald-200 bg-emerald-50/95 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/95 dark:text-emerald-200"
                    : "border-amber-200 bg-amber-50/95 text-amber-900 dark:border-amber-800 dark:bg-amber-950/95 dark:text-amber-200"
                }`}
              >
                {smartNotice.ok ? <Check className="h-3.5 w-3.5 shrink-0" /> : <Sparkles className="h-3.5 w-3.5 shrink-0" />}
                <span>{smartNotice.text}</span>
              </div>
            </div>
          )}
          <div className="rp-no-scrollbar flex w-full max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto rounded-2xl border border-slate-200 bg-white/95 px-2.5 py-2 shadow-xl backdrop-blur-md sm:w-auto sm:max-w-[95vw] sm:gap-2 sm:px-3.5 sm:py-2.5 dark:border-slate-700 dark:bg-slate-900/95">
            <Grid2x2 className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-slate-900 tnum dark:text-white">
              已选 {selectedEntries.length} 站
            </span>

            <div className="hidden shrink-0 items-center gap-1 lg:flex">
              {selectedEntries.slice(0, 4).map((entry) => (
                <span
                  key={entry.domain}
                  title={entry.domain}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <span className="max-w-[110px] truncate">{entry.name || entry.domain}</span>
                  <button
                    type="button"
                    onClick={() => toggleSelect(entry.domain)}
                    className="shrink-0 text-slate-400 hover:text-rose-500"
                    aria-label={`取消选择 ${entry.name || entry.domain}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              {selectedEntries.length > 4 && (
                <span className="shrink-0 whitespace-nowrap rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-500 tnum dark:bg-slate-800 dark:text-slate-400">
                  +{selectedEntries.length - 4}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => openSitesInWorkspace(selectedEntries)}
              title="直接在站内同屏打开选中站点（最多 4 窗并排签到、领 Key）"
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 sm:min-h-0 sm:px-3 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
            >
              <Monitor className="h-3.5 w-3.5 shrink-0" />
              <span>同屏开窗{selectedEntries.length > 1 ? ` (${Math.min(4, selectedEntries.length)})` : ""}</span>
            </button>

            <button
              type="button"
              onClick={handleBatchAutoSyncSelected}
              disabled={selectedSyncingCount > 0}
              title={
                hasCompanion
                  ? "通过浏览器伴侣批量抓取选中站点的 API Key、余额与分组"
                  : "同屏打开选中站点，登录并安装伴侣后自动抓取 Key 与余额"
              }
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-60 sm:min-h-0 sm:px-3"
            >
              {selectedSyncingCount > 0 ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>{selectedSyncingCount > 0 ? "抓取中..." : "批量抓 Key"}</span>
            </button>

            <button
              type="button"
              onClick={handleBatchMarkCheckedIn}
              title="把选中站点全部标记为今日已签到"
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-100 sm:min-h-0 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300"
            >
              <CalendarCheck className="h-3.5 w-3.5 shrink-0" />
              <span>一键打卡</span>
            </button>

            {selectedWithKeyCount > 0 && (
              <button
                type="button"
                onClick={() => void handleBatchProbe()}
                disabled={Boolean(batchProgress)}
                title="批量测活选中站点的 API Key"
                className="inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 disabled:opacity-50 sm:min-h-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                {batchProgress ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
                ) : (
                  <Activity className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>{batchProgress ? `${batchProgress.done}/${batchProgress.total}` : "批量测活"}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleDockQuickShare()}
              title="一键生成并复制这批选中公益站的无密分享链接"
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-emerald-300 hover:text-emerald-700 sm:min-h-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              {dockShareCopied ? (
                <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
              ) : (
                <Share2 className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>{dockShareCopied ? "已复制链接" : "打包分享"}</span>
            </button>

            <button
              type="button"
              onClick={() => setSelectedDomains([])}
              className="min-h-[36px] shrink-0 whitespace-nowrap px-1.5 text-xs text-slate-400 hover:text-slate-700 sm:min-h-0 sm:px-1 dark:hover:text-slate-200"
            >
              清空
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
