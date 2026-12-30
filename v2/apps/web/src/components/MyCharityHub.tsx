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
  Loader2,
  Monitor,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Share2,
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
  /** Controlled capture drawer state from FreeWelfarePage header button */
  captureOpen?: boolean;
  onCaptureOpenChange?: (open: boolean) => void;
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

/**
 * Strip raw internal patrol / batch-registration / gate tags so user notes stay clean.
 */
const INTERNAL_MACHINE_NOTE_RE =
  /^(?:auto_closed[:_][^\s]*|batch_reg[:_][^\s]*|probe_[a-z0-9_:-]+|auto_reg[:_][^\s]*|待\s*Gate\d[^\s]*|24h实况[^\s]*|日吞吐[^\s]*|公告\d+条)$/i;

const INTERNAL_PATROL_WHOLE_RE =
  /^(?:实况增量入围|自动巡检|auto_closed[:_]|batch_reg[:_]|auto_reg[:_])/i;

function cleanDisplayNote(raw: string | undefined): string {
  const s = (raw || "").trim();
  if (!s) return "";
  if (INTERNAL_PATROL_WHOLE_RE.test(s) || INTERNAL_MACHINE_NOTE_RE.test(s)) return "";
  const parts = s
    .split(/\s*[·|]\s*/)
    .map((p) => p.trim())
    .filter((p) => Boolean(p) && !INTERNAL_MACHINE_NOTE_RE.test(p) && !/待\s*Gate\d/i.test(p));
  return parts.join(" · ");
}

/** Whether a vault entry belongs to the user's Charity / Free stations by default. */
export function isCharityVaultEntry(entry: VaultEntry): boolean {
  if (entry.tag === "免费试" || entry.tag === "公益站") return true;
  if (entry.checkinSupported === true) return true;
  const note = (entry.note || "").toLowerCase();
  if (/(?:公益|免费|0倍率|白嫖|日签|签到|好友分享|体验金|free)/i.test(note)) return true;
  if ((entry.domain || "").toLowerCase().includes("free.")) return true;
  return false;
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
 * Multi-format parser: extracts BaseURL, API Key, Model, Group & Invite Note
 * from messy WeChat/QQ/Linux.do messages, .env blocks, curl commands, JSON, or bare sk- keys.
 */
function parseSmartSnippet(rawText: string, fallbackDomain?: string): ParsedSnippetSite[] {
  const text = rawText.trim();
  if (!text) return [];

  // 1. JSON array / object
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
        out.push({
          domain: u.domain,
          baseUrl: u.baseUrl,
          name,
          apiKey: apiKey === "YOUR_API_KEY" ? "" : apiKey,
          model,
          group,
          note: note || undefined,
        });
      }
      if (out.length > 0) return out;
    } catch {
      // fall through
    }
  }

  // 2. Block-level parse
  const blocks = text
    .split(/\n\s*\n+/)
    .map((b) => b.trim())
    .filter(Boolean);
  const chunks = blocks.length > 1 ? blocks : [text];
  const byDomain = new Map<string, ParsedSnippetSite>();

  for (const chunk of chunks) {
    const urls = Array.from(chunk.matchAll(/https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?::\d+)?(?:\/[^\s"'`<>]*)?/g)).map(
      (m) => m[0],
    );
    const keys = Array.from(
      chunk.matchAll(/\b(?:sk-[A-Za-z0-9_-]{14,}|Bearer\s+([A-Za-z0-9._-]{16,}))\b/gi),
    ).map((m) => (m[1] ? m[1] : m[0]));

    const modelMatch = chunk.match(
      /(?:模型|model)\s*[:：=]\s*["']?([a-zA-Z0-9._:/-]{3,60})["']?|\b((?:deepseek|claude|gpt|gemini|grok|qwen|glm|kimi|minimax)[a-zA-Z0-9._-]{2,48})\b/i,
    );
    const model = (modelMatch?.[1] || modelMatch?.[2] || "").trim() || undefined;

    const groupMatch = chunk.match(/(?:分组|group|倍率组)\s*[:：=]\s*["'\[]?([^\s"'\]\n,，;；]{1,32})/i);
    const group = groupMatch?.[1]?.trim() || undefined;

    const inviteMatch = chunk.match(/(?:邀请码|兑换码|口令|aff|code)\s*[:：=]\s*([A-Za-z0-9_-]{3,40})/i);
    const inviteNote = inviteMatch?.[1] ? `邀请/兑换码 ${inviteMatch[1]}` : undefined;

    if (urls.length > 1 && keys.length >= 1) {
      const lines = chunk.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        const uMatch = line.match(/https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?::\d+)?(?:\/[^\s"'`<>]*)?/);
        if (!uMatch) continue;
        const u = sanitizePublicUrl(uMatch[0]);
        if (!u) continue;
        const kMatch = line.match(/\b(sk-[A-Za-z0-9_-]{14,})\b/);
        const mMatch = line.match(/\b((?:deepseek|claude|gpt|gemini|grok|qwen|glm|kimi)[a-zA-Z0-9._-]{2,48})\b/i);
        const prev = byDomain.get(u.domain);
        byDomain.set(u.domain, {
          domain: u.domain,
          baseUrl: u.baseUrl,
          name: prev?.name || u.domain,
          apiKey: kMatch?.[1] || prev?.apiKey || "",
          model: mMatch?.[1] || prev?.model || model,
          group: prev?.group || group,
          note: prev?.note || inviteNote,
        });
      }
      continue;
    }

    const chosenUrl = urls[0] ? sanitizePublicUrl(urls[0]) : fallbackDomain ? sanitizePublicUrl(fallbackDomain) : null;
    if (!chosenUrl) continue;

    const nameMatch = chunk.match(/(?:站名|名称|公益站|站点)\s*[:：=]\s*([^\n,，|]{2,28})/);
    const cleanName = nameMatch?.[1]?.trim() || chosenUrl.domain;
    const prev = byDomain.get(chosenUrl.domain);
    byDomain.set(chosenUrl.domain, {
      domain: chosenUrl.domain,
      baseUrl: chosenUrl.baseUrl,
      name: prev?.name && prev.name !== chosenUrl.domain ? prev.name : cleanName,
      apiKey: keys[0] || prev?.apiKey || "",
      model: model || prev?.model,
      group: group || prev?.group,
      note: inviteNote || prev?.note,
    });
  }

  return Array.from(byDomain.values());
}

/** Encode a zero-secret shareable pack into a URL-safe base64 payload. */
export function encodeSharedCharityPack(pack: SharedCharityPack): string {
  const safe: SharedCharityPack = {
    v: 1,
    title: (pack.title || "我的公益站合集").trim().slice(0, 60),
    items: pack.items
      .slice(0, MAX_SHARE_ITEMS)
      .map((it) => {
        const parsed = sanitizePublicUrl(it.u);
        if (!parsed) return null;
        const cleanNote = scrubKeyLikeTokens(cleanDisplayNote(it.d)).slice(0, 120);
        const item: SharedCharityItem = {
          n: (it.n || parsed.domain).trim().slice(0, 48),
          u: parsed.baseUrl,
        };
        if (it.m?.trim()) item.m = it.m.trim().slice(0, 64);
        if (it.g?.trim()) item.g = it.g.trim().slice(0, 40);
        if (cleanNote) item.d = cleanNote;
        if (it.c) item.c = true;
        return item;
      })
      .filter((x): x is SharedCharityItem => x !== null),
  };
  return toBase64Url(JSON.stringify(safe));
}

/** Decode & validate a ?pack=... share payload safely. Never accepts API keys. */
export function decodeSharedCharityPack(encoded: string | null | undefined): SharedCharityPack | null {
  const raw = (encoded || "").trim();
  if (!raw || raw.length > MAX_SHARE_ENCODED_LEN) return null;
  try {
    const obj = JSON.parse(fromBase64Url(raw)) as unknown;
    if (!obj || typeof obj !== "object") return null;
    const rec = obj as Record<string, unknown>;
    if (!Array.isArray(rec.items) || rec.items.length === 0) return null;
    const items: SharedCharityItem[] = [];
    for (const entry of rec.items.slice(0, MAX_SHARE_ITEMS)) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as Record<string, unknown>;
      const rawUrl = typeof e.u === "string" ? e.u : typeof e.d === "string" && e.d.includes(".") ? e.d : "";
      const parsed = sanitizePublicUrl(rawUrl);
      if (!parsed) continue;
      const item: SharedCharityItem = {
        n: (typeof e.n === "string" && e.n.trim() ? e.n.trim() : parsed.domain).slice(0, 48),
        u: parsed.baseUrl,
      };
      if (typeof e.m === "string" && e.m.trim()) item.m = e.m.trim().slice(0, 64);
      if (typeof e.g === "string" && e.g.trim()) item.g = e.g.trim().slice(0, 40);
      const rawNote = typeof e.t === "string" ? e.t : typeof e.d === "string" && e.u ? e.d : "";
      if (rawNote.trim()) item.d = scrubKeyLikeTokens(cleanDisplayNote(rawNote)).slice(0, 120);
      if (e.c === true || e.c === 1) item.c = true;
      items.push(item);
    }
    if (items.length === 0) return null;
    return {
      v: 1,
      title: (typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : "好友分享的公益站合集").slice(
        0,
        60,
      ),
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
        const m = keys[0]?.model || e.model || "deepseek-v4.1-flash";
        const prefix = idx === 0 ? "OPENAI" : `CHARITY_${idx + 1}`;
        return [
          `# ${e.name} (${e.domain})`,
          `${prefix}_BASE_URL=${e.baseUrl.replace(/\/+$/, "")}/v1`,
          `${prefix}_API_KEY=${k}`,
          `${prefix}_MODEL=${m}`,
        ].join("\n");
      })
      .join("\n\n");
  }

  if (fmt === "claude_code") {
    const primary = entries.find((e) => getAllEntryKeys(e).length > 0) || entries[0];
    if (!primary) return "";
    const k = getAllEntryKeys(primary)[0]?.apiKey || "YOUR_API_KEY";
    const m = getAllEntryKeys(primary)[0]?.model || primary.model || "claude-sonnet-5-5";
    return [
      `# ${primary.name} — Claude Code 环境变量`,
      `export ANTHROPIC_BASE_URL="${primary.baseUrl.replace(/\/+$/, "")}"`,
      `export ANTHROPIC_AUTH_TOKEN="${k}"`,
      `export ANTHROPIC_MODEL="${m}"`,
    ].join("\n");
  }

  if (fmt === "new_api_json") {
    const channels = entries.map((e) => {
      const keys = getAllEntryKeys(e);
      return {
        name: e.name,
        base_url: e.baseUrl.replace(/\/+$/, ""),
        key: keys[0]?.apiKey || "",
        models: keys[0]?.model || e.model || "deepseek-v4.1-flash",
        group: keys[0]?.groupName || "default",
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
  captureOpen,
  onCaptureOpenChange,
  onOpenInvokePool,
  onOpenDirectory,
}: MyCharityHubProps) {
  const { vault, authToken, authUnlocked, companionExtVersion, compare } = useAppStore();
  const today = getLocalDateStr();
  const hasCompanion = Boolean(companionExtVersion);

  // Scope toggle: charity stations by default; user can optionally include entire vault
  const [showAllVault, setShowAllVault] = useState(false);
  const [filter, setFilter] = useState<HubFilter>("all");
  const [search, setSearch] = useState("");
  const [selectedDomains, setSelectedDomains] = useState<string[]>([]);

  // Unified capture / export drawer state
  const [internalCaptureOpen, setInternalCaptureOpen] = useState(false);
  const isCaptureOpen = captureOpen ?? internalCaptureOpen;
  const setCaptureOpen = (next: boolean) => {
    setInternalCaptureOpen(next);
    onCaptureOpenChange?.(next);
  };

  const [exportOpen, setExportOpen] = useState(false);
  const [exportFmt, setExportFmt] = useState<ExportFormat>("env");
  const [exportCopyState, setExportCopyState] = useState<"idle" | "ok" | "fail">("idle");

  const [smartPasteInput, setSmartPasteInput] = useState("");
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Per-row lightweight inline controls
  const [quickKeyDom, setQuickKeyDom] = useState<string | null>(focusDomain || null);
  const [quickKeyText, setQuickKeyText] = useState("");
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [openMenuDom, setOpenMenuDom] = useState<string | null>(null);

  const [editingNoteDom, setEditingNoteDom] = useState<string | null>(null);
  const [editingNoteVal, setEditingNoteVal] = useState("");

  // Companion live account sync & probe state
  const [syncingDom, setSyncingDom] = useState<Record<string, boolean>>({});
  const [dockShareCopied, setDockShareCopied] = useState(false);
  const [probingDom, setProbingDom] = useState<Record<string, boolean>>({});
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);

  const batchSyncRef = useRef<{
    batchId: string;
    total: number;
    done: number;
    keys: number;
    syncedSites: number;
    unauthDomains: string[];
  } | null>(null);

  const showToast = (text: string, ok = true) => {
    setNotice({ ok, text });
    window.setTimeout(() => {
      setNotice((cur) => (cur?.text === text ? null : cur));
    }, 4500);
  };

  useEffect(() => {
    if (focusDomain) {
      setQuickKeyDom(focusDomain.trim().toLowerCase());
    }
  }, [focusDomain]);

  // Close row overflow menu on outside click
  useEffect(() => {
    if (!openMenuDom) return;
    const onDocClick = () => setOpenMenuDom(null);
    window.addEventListener("click", onDocClick);
    return () => window.removeEventListener("click", onDocClick);
  }, [openMenuDom]);

  // Ping companion extension on mount & listen for direct sync results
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
              `批量抓 Key ${st.done}/${st.total}：已同步 ${st.syncedSites} 站（${st.keys} 把），${st.unauthDomains.length} 站未登录可点「同屏开窗」`,
              st.syncedSites > 0,
            );
            return;
          }
          const entry = appStore.getSnapshot().vault.find((v) => v.domain === dom);
          showToast("当前站点未登录，已打开站内小窗，登录后会自动抓 Key 与余额", false);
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
            `批量抓 Key ${st.done}/${st.total}：已同步 ${st.syncedSites} 站（收录 ${st.keys} 把）${st.unauthDomains.length > 0 ? `，${st.unauthDomains.length} 站未登录` : ""}`,
            true,
          );
          return;
        }

        showToast(
          importedKeys > 0
            ? `已自动同步 ${dom}：收录 ${importedKeys} 把 Key${balStr ? ` · 余额 ${balStr}` : ""}`
            : `已读取 ${dom} 登录态${balStr ? `（余额 ${balStr}）` : ""}，站内建 Key 后会自动入库`,
          true,
        );
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Charity-scoped vault vs full vault
  const charityVault = useMemo(() => vault.filter(isCharityVaultEntry), [vault]);
  const hiddenNonCharityCount = Math.max(0, vault.length - charityVault.length);
  const effectiveVault = useMemo(() => {
    if (showAllVault || charityVault.length === 0) return vault;
    return charityVault;
  }, [showAllVault, charityVault, vault]);

  const stats = useMemo(() => {
    let withKey = 0;
    let checkinTodo = 0;
    for (const v of effectiveVault) {
      if (getAllEntryKeys(v).length > 0) withKey += 1;
      if (isCheckinTracked(v) && v.lastCheckinDate !== today) checkinTodo += 1;
    }
    return { total: effectiveVault.length, withKey, checkinTodo };
  }, [effectiveVault, today]);

  const filteredVault = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return effectiveVault.filter((entry) => {
      if (filter === "with_key" && getAllEntryKeys(entry).length === 0) return false;
      if (filter === "checkin_todo" && (!isCheckinTracked(entry) || entry.lastCheckinDate === today)) return false;
      if (!kw) return true;
      const keys = getAllEntryKeys(entry);
      const hay = [
        entry.name,
        entry.domain,
        entry.baseUrl,
        cleanDisplayNote(entry.note),
        entry.model || "",
        ...keys.map((k) => `${k.label} ${k.groupName || ""} ${k.model || ""}`),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(kw);
    });
  }, [effectiveVault, filter, search, today]);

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
    return filteredVault.length > 0 ? filteredVault : effectiveVault;
  }, [selectedEntries, filteredVault, effectiveVault]);

  const parsedPreview = useMemo(() => parseSmartSnippet(smartPasteInput), [smartPasteInput]);

  const exportText = useMemo(() => buildExportPayload(targetEntries, exportFmt), [targetEntries, exportFmt]);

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

  const commitParsedSites = (sites: ParsedSnippetSite[]) => {
    if (sites.length === 0) {
      showToast("未识别到有效网址，请贴入含 https:// 的配置或消息文本", false);
      return;
    }
    let keyCount = 0;
    for (const s of sites) {
      const existing = vault.find((v) => v.domain === s.domain);
      const model = s.model || existing?.model || "deepseek-v4.1-flash";
      const protocol: "openai" | "anthropic" = model.toLowerCase().includes("claude") ? "anthropic" : "openai";
      const note = s.note || cleanDisplayNote(existing?.note) || "";

      appStore.upsertVault({
        domain: s.domain,
        name: existing?.name || s.name || s.domain,
        baseUrl: existing?.baseUrl || s.baseUrl,
        apiKey: s.apiKey || existing?.apiKey || "",
        note,
        model,
        protocol,
        tag: "免费试",
        status: existing?.status || "registered",
        checkinSupported: existing?.checkinSupported ?? true,
      });

      if (s.apiKey) {
        keyCount += 1;
        appStore.addKeyToSite(s.domain, existing?.name || s.name || s.domain, {
          label: s.group ? `${s.group} Key` : "自动收录 Key",
          apiKey: s.apiKey,
          groupName: s.group,
          model,
          protocol,
        });
      }

      if (authToken && authUnlocked) {
        void saveEncryptedSiteBundle(
          s.domain,
          {
            domain: s.domain,
            apiKey: s.apiKey || existing?.apiKey || undefined,
            notes: note || undefined,
          },
          authToken,
        );
      }
    }

    showToast(
      `已收录 ${sites.length} 家公益站${keyCount > 0 ? `（含 ${keyCount} 把 API Key）` : ""}`,
      true,
    );
    setSmartPasteInput("");
    setCaptureOpen(false);
  };

  const handleClipboardAutoCapture = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.readText) {
      showToast("浏览器未开放剪贴板读取，请直接在下方框内 Ctrl+V 粘贴", false);
      return;
    }
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      if (!clip) {
        showToast("剪贴板为空，请先复制公益站网址或配置文本", false);
        return;
      }
      const parsed = parseSmartSnippet(clip);
      if (parsed.length > 0) {
        commitParsedSites(parsed);
      } else {
        setSmartPasteInput(clip);
        showToast("已读入剪贴板内容，补充 https:// 网址即可一键收录", false);
      }
    } catch {
      showToast("请允许剪贴板权限，或直接按 Ctrl+V 粘贴到下方框内", false);
    }
  };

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
      showToast("已同屏打开前 4 家选中站点（单次最多 4 窗并排）", true);
    }
  };

  const handleAutoSyncFromStation = (entry: VaultEntry) => {
    if (!hasCompanion) {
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

  const handleBatchAutoSyncSelected = () => {
    if (selectedEntries.length === 0) return;
    if (!hasCompanion) {
      openSitesInWorkspace(selectedEntries);
      showToast("未连浏览器伴侣，已为你同屏打开选中站点；装伴侣后支持后台批量抓 Key", false);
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

  const handleBatchMarkCheckedIn = () => {
    if (selectedEntries.length === 0) return;
    for (const entry of selectedEntries) {
      appStore.markSiteCheckedIn(entry.domain, today);
    }
    showToast(`已为 ${selectedEntries.length} 家选中公益站完成今日签到打卡`, true);
  };

  const handleDockQuickShare = async () => {
    if (selectedEntries.length === 0) return;
    const pack: SharedCharityPack = {
      v: 1,
      title: `我自用的 ${selectedEntries.length} 家免费公益站`,
      items: selectedEntries.map((e) => {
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
    const url = `${origin}/free?tab=hub&pack=${encoded}`;
    const ok = await copyText(url);
    if (ok) {
      setDockShareCopied(true);
      showToast(`已复制 ${selectedEntries.length} 家公益站的无密分享链接（自动隐藏全部 Key）`, true);
      window.setTimeout(() => setDockShareCopied(false), 2000);
    } else {
      showToast("复制失败，请检查浏览器剪贴板权限", false);
    }
  };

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

  const handleBatchProbeSelected = async () => {
    const candidates = selectedEntries.filter((e) => getAllEntryKeys(e).length > 0);
    if (candidates.length === 0 || batchProgress) return;
    setBatchProgress({ done: 0, total: candidates.length });
    let done = 0;
    for (const entry of candidates) {
      await handleProbeEntry(entry);
      done += 1;
      setBatchProgress({ done, total: candidates.length });
    }
    showToast(`已完成 ${candidates.length} 家选中站点测活`, true);
    setTimeout(() => setBatchProgress(null), 1200);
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
          "",
        tag: "免费试",
        status: existing?.status || "registered",
        checkinSupported: existing?.checkinSupported ?? Boolean(it.c),
      });
      added += 1;
    }
    showToast(`已导入 ${added} 家公益站（不含任何他人密钥）`, true);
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

  const allVisibleSelected =
    filteredVault.length > 0 && filteredVault.every((v) => selectedDomains.includes(v.domain));

  return (
    <div className={`min-w-0 ${selectedEntries.length > 0 ? "pb-20" : ""}`}>
      {/* Incoming Shared Pack Preview Banner (only when ?pack=... present) */}
      {incomingPack && (
        <section className="border-b border-emerald-200/80 bg-emerald-50/55 px-4 py-3 dark:border-emerald-900/70 dark:bg-emerald-950/25">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <Share2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                <h2 className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                  收到分享合集：{incomingPack.title}（{incomingPack.items.length} 家公益站，不含密钥）
                </h2>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {incomingPack.items.slice(0, 8).map((it) => (
                  <span
                    key={it.u}
                    className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 ring-1 ring-emerald-200/80 dark:bg-slate-900 dark:text-slate-200 dark:ring-emerald-800/70"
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
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-[12px] font-semibold text-white hover:bg-emerald-700"
              >
                <Plus className="h-3.5 w-3.5" />
                一键导入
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

      {/* SINGLE Clean Filter Bar (zero duplicate batch buttons; batch actions live in the bottom dock!) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "all" as const, label: "全部", count: stats.total },
              { id: "with_key" as const, label: "有 Key", count: stats.withKey },
              { id: "checkin_todo" as const, label: "待签", count: stats.checkinTodo },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium transition-colors tnum ${
                  active
                    ? "bg-slate-900 font-semibold text-white dark:bg-blue-600"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <span>{tab.label}</span>
                {tab.count > 0 && (
                  <span
                    className={`rounded px-1 py-px font-mono text-[10.5px] ${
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

          {hiddenNonCharityCount > 0 && charityVault.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAllVault((v) => !v)}
              className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11.5px] font-medium transition-colors tnum ${
                showAllVault
                  ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
                  : "border-slate-200 text-slate-500 hover:border-slate-300 hover:text-slate-700 dark:border-slate-700 dark:text-slate-400"
              }`}
              title="默认只列公益/免费/签到站；开启后可同时查看密码本里的其他商业站"
            >
              <span>含全部密码本 ({vault.length})</span>
            </button>
          )}

          <div className="relative ml-0.5">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜站点 / 模型..."
              className="h-7 w-40 rounded-lg border border-slate-200 bg-slate-50/70 pl-7 pr-2 text-[12px] text-slate-800 placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {captureOpen === undefined && (
            <button
              type="button"
              onClick={() => setCaptureOpen(!isCaptureOpen)}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-blue-600 px-2.5 text-[12px] font-semibold text-white hover:bg-blue-700"
            >
              <Plus className="h-3.5 w-3.5" />
              录入 / 识别
            </button>
          )}
          <button
            type="button"
            onClick={() => setExportOpen((v) => !v)}
            disabled={effectiveVault.length === 0}
            className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[12px] font-medium transition-colors disabled:opacity-45 ${
              exportOpen
                ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            }`}
          >
            <Download className="h-3.5 w-3.5" />
            <span>导出</span>
          </button>
        </div>
      </div>

      {/* Inline Toast ONLY when floating dock is closed (NEVER double-toast!) */}
      {notice && selectedEntries.length === 0 && (
        <div
          className={`flex items-center justify-between border-b px-4 py-2 text-[12px] font-medium ${
            notice.ok
              ? "border-emerald-200/70 bg-emerald-50/70 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/35 dark:text-emerald-300"
              : "border-amber-200/80 bg-amber-50/70 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-300"
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            {notice.ok ? <Check className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
            {notice.text}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Unified Smart Capture Drawer (Clipboard 1-Click + Multi-Format Paste in ONE place) */}
      {isCaptureOpen && (
        <section className="border-b border-blue-200/70 bg-blue-50/30 px-4 py-3 dark:border-blue-900/60 dark:bg-blue-950/20">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-900 dark:text-white">
              <Sparkles className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              粘贴群消息 / .env / curl / JSON，自动拆出 BaseURL、Key 与模型
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleClipboardAutoCapture()}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-slate-900 px-2.5 text-[11.5px] font-semibold text-white hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500"
              >
                <ClipboardPaste className="h-3 w-3" />
                读取剪贴板
              </button>
              <button
                type="button"
                onClick={() => setCaptureOpen(false)}
                className="text-slate-400 hover:text-slate-700"
                aria-label="收起录入"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          <textarea
            rows={3}
            value={smartPasteInput}
            onChange={(e) => setSmartPasteInput(e.target.value)}
            placeholder={"直接粘贴任意内容，支持一次导入多家站：\nhttps://free.example.com  sk-xxxxxxxxxxxx  模型 deepseek-v4.1-flash"}
            className="w-full rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-[12px] text-slate-800 placeholder:text-slate-400 focus:border-blue-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
              {parsedPreview.length > 0 ? (
                <>
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                    已识别 {parsedPreview.length} 家：
                  </span>
                  {parsedPreview.slice(0, 5).map((p) => (
                    <span
                      key={p.domain}
                      className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700 ring-1 ring-emerald-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-emerald-800"
                    >
                      <span>{p.domain}</span>
                      {p.apiKey && <span className="text-emerald-600">·含Key</span>}
                    </span>
                  ))}
                </>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">
                  密钥只存在本地浏览器与你的加密保险箱，不会明文上传。
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={parsedPreview.length === 0}
              onClick={() => commitParsedSites(parsedPreview)}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-3.5 text-[12px] font-semibold text-white hover:bg-blue-700 disabled:opacity-45"
            >
              <Check className="h-3.5 w-3.5" />
              一键收录{parsedPreview.length > 0 ? ` (${parsedPreview.length})` : ""}
            </button>
          </div>
        </section>
      )}

      {/* Compact Export Drawer */}
      {exportOpen && effectiveVault.length > 0 && (
        <section className="border-b border-slate-200/80 bg-slate-50/75 px-4 py-3 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "env" as const, label: ".env 环境变量" },
                  { id: "claude_code" as const, label: "Claude Code" },
                  { id: "new_api_json" as const, label: "New API JSON" },
                  { id: "text" as const, label: "纯文本清单（无 Key）" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setExportFmt(opt.id)}
                  className={`rounded-md px-2.5 py-1 text-[11.5px] font-medium ${
                    exportFmt === opt.id
                      ? "bg-slate-900 text-white dark:bg-blue-600"
                      : "bg-white text-slate-600 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyText(exportText);
                  setExportCopyState(ok ? "ok" : "fail");
                  setTimeout(() => setExportCopyState("idle"), 2000);
                }}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-blue-600 px-2.5 text-[11.5px] font-semibold text-white hover:bg-blue-700"
              >
                <Copy className="h-3 w-3" />
                {exportCopyState === "ok" ? "已复制" : exportCopyState === "fail" ? "复制失败" : "复制"}
              </button>
              <button
                type="button"
                onClick={handleDownloadExport}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Download className="h-3 w-3" />
                下载
              </button>
              <button type="button" onClick={() => setExportOpen(false)} className="text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          <pre className="max-h-40 overflow-auto rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-[11px] leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
            {exportText}
          </pre>
        </section>
      )}

      {/* Main Content: Empty State or 4-Column Decluttered Table */}
      {effectiveVault.length === 0 ? (
        <div className="px-4 py-14 text-center">
          <p className="text-[14px] font-semibold text-slate-900 dark:text-white">
            还没有收录公益站
          </p>
          <p className="mx-auto mt-1 max-w-md text-[12px] text-slate-500 dark:text-slate-400">
            从「公益榜」勾选批量收进这里，或点右上角「录入 / 识别」直接粘贴群聊配置。
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            {onOpenDirectory && (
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
              onClick={() => setCaptureOpen(true)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-3.5 text-[12px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <Sparkles className="h-3.5 w-3.5 text-blue-600" />
              粘贴自动识别
            </button>
          </div>
        </div>
      ) : filteredVault.length === 0 ? (
        <div className="px-4 py-12 text-center text-[12.5px] text-slate-500">
          当前筛选条件下没有匹配的站点。
          <button
            type="button"
            onClick={() => {
              setFilter("all");
              setSearch("");
            }}
            className="ml-2 font-medium text-blue-600 hover:underline"
          >
            查看全部
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200/80 bg-slate-50/75 text-[11px] font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                <th className="w-10 py-2.5 pl-4 pr-1 text-center">
                  <input
                    type="checkbox"
                    aria-label="全选当前列表"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAll}
                    className="rounded border-slate-300"
                  />
                </th>
                <th className="py-2.5 px-3">站点</th>
                <th className="py-2.5 px-3">API Key</th>
                <th className="py-2.5 px-3">签到</th>
                <th className="py-2.5 pl-2 pr-4 text-right">操作</th>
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
                const isMenuOpen = openMenuDom === entry.domain;
                const lastTest = firstKey?.lastTest ?? entry.lastTest ?? null;
                const baseOrigin = (entry.baseUrl || `https://${entry.domain}`).replace(/\/+$/, "");
                const displayNote = cleanDisplayNote(entry.note);
                const groupHint = firstKey?.groupName || entry.usableGroups?.[0]?.name || "";

                return (
                  <tr
                    key={entry.domain}
                    className={`transition-colors hover:bg-slate-50/75 dark:hover:bg-slate-800/35 ${
                      isSelected ? "bg-blue-50/35 dark:bg-blue-950/20" : ""
                    }`}
                  >
                    {/* Checkbox */}
                    <td className="py-3.5 pl-4 pr-1 text-center align-middle">
                      <input
                        type="checkbox"
                        aria-label={`选择 ${entry.name}`}
                        checked={isSelected}
                        onChange={() => toggleSelect(entry.domain)}
                        className="rounded border-slate-300"
                      />
                    </td>

                    {/* Col 1: Station Identity + Balance + Clean Note (only when non-empty) */}
                    <td className="min-w-[230px] max-w-[340px] py-3.5 px-3 align-middle">
                      <div className="flex items-center gap-2.5">
                        <StationBrandAvatar
                          name={entry.name}
                          domain={entry.domain}
                          size={32}
                          isVerified={Boolean(lastTest?.ok)}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => appStore.openMiniBrowser(entry.domain, entry.name || entry.domain)}
                              title="站内小窗打开此站点"
                              className="truncate text-[13.5px] font-bold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                            >
                              {entry.name}
                            </button>
                            {entry.balanceNote && (
                              <span className="shrink-0 rounded bg-emerald-50 px-1.5 py-px font-mono text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-800">
                                {entry.balanceNote}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-400 dark:text-slate-500">
                            <span className="truncate font-mono">{entry.domain}</span>
                            {groupHint && (
                              <span className="shrink-0 rounded bg-slate-100 px-1 py-px text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                {groupHint}
                              </span>
                            )}
                          </div>

                          {isEditingNote ? (
                            <form
                              onSubmit={(ev) => {
                                ev.preventDefault();
                                appStore.upsertVault({ ...entry, note: editingNoteVal.trim() });
                                setEditingNoteDom(null);
                              }}
                              className="mt-1.5 flex items-center gap-1"
                            >
                              <input
                                type="text"
                                autoFocus
                                value={editingNoteVal}
                                onChange={(e) => setEditingNoteVal(e.target.value)}
                                placeholder="邀请码 / 分组备注"
                                className="h-6 flex-1 rounded border border-blue-300 bg-white px-2 text-[11px] dark:border-blue-700 dark:bg-slate-900"
                              />
                              <button type="submit" className="rounded bg-blue-600 px-2 py-0.5 text-[11px] font-medium text-white">
                                存
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingNoteDom(null)}
                                className="text-[11px] text-slate-400 hover:text-slate-600"
                              >
                                取消
                              </button>
                            </form>
                          ) : displayNote ? (
                            <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400" title={displayNote}>
                              {displayNote}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    </td>

                    {/* Col 2: API Key (1 clean primary action + quiet manual paste) */}
                    <td className="min-w-[210px] py-3.5 px-3 align-middle">
                      {firstKey ? (
                        <div className="space-y-1">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleCopyWithId(`k:${entry.domain}`, firstKey.apiKey)}
                              title="点击复制 API Key"
                              className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 font-mono text-[11.5px] font-medium text-slate-700 hover:bg-slate-200/80 dark:bg-slate-800 dark:text-slate-200"
                            >
                              <span>
                                {revealedKeys[entry.domain] ? firstKey.apiKey.slice(0, 22) : maskKey(firstKey.apiKey)}
                              </span>
                              {copiedId === `k:${entry.domain}` ? (
                                <Check className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <Copy className="h-3 w-3 text-slate-400" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setRevealedKeys((prev) => ({ ...prev, [entry.domain]: !prev[entry.domain] }))
                              }
                              className="rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                              aria-label={revealedKeys[entry.domain] ? "隐藏 Key" : "显示 Key"}
                            >
                              {revealedKeys[entry.domain] ? (
                                <EyeOff className="h-3.5 w-3.5" />
                              ) : (
                                <Eye className="h-3.5 w-3.5" />
                              )}
                            </button>
                            {keys.length > 1 && (
                              <span className="font-mono text-[10.5px] text-slate-400">+{keys.length - 1}</span>
                            )}
                          </div>
                          {lastTest && (
                            <div className="flex items-center gap-1.5 text-[11px] tnum">
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  lastTest.ok ? "bg-emerald-500" : "bg-rose-500"
                                }`}
                              />
                              <span
                                className={
                                  lastTest.ok
                                    ? "font-medium text-emerald-700 dark:text-emerald-400"
                                    : "text-rose-600 dark:text-rose-400"
                                }
                              >
                                {isProbing
                                  ? "测活中..."
                                  : lastTest.ok
                                    ? `${Math.round(lastTest.elapsedMs)}ms`
                                    : lastTest.error
                                      ? lastTest.error.slice(0, 18)
                                      : `异常 ${lastTest.httpStatus || ""}`}
                              </span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleAutoSyncFromStation(entry)}
                            disabled={isSyncing}
                            title={
                              hasCompanion
                                ? "自动同步此站点已登录账号的 Key 与余额"
                                : "在站内小窗打开并自动抓取 Key"
                            }
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-blue-50 px-2.5 text-[11.5px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-55 dark:bg-blue-950/60 dark:text-blue-300"
                          >
                            {isSyncing ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3 w-3" />
                            )}
                            <span>{isSyncing ? "抓取中" : "自动抓 Key"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setQuickKeyDom(isQuickKeyOpen ? null : entry.domain);
                              setQuickKeyText("");
                            }}
                            className="text-[11.5px] text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                          >
                            {isQuickKeyOpen ? "取消" : "手贴"}
                          </button>
                        </div>
                      )}

                      {isQuickKeyOpen && (
                        <form
                          onSubmit={(ev) => handleQuickSmartKeySave(entry, ev)}
                          className="mt-2 flex items-center gap-1.5"
                        >
                          <input
                            type="text"
                            autoFocus
                            value={quickKeyText}
                            onChange={(e) => setQuickKeyText(e.target.value)}
                            placeholder="粘贴 sk-... 或任意配置文本"
                            className="h-7 min-w-[160px] flex-1 rounded-md border border-blue-300 bg-white px-2 font-mono text-[11.5px] focus:outline-none dark:border-blue-700 dark:bg-slate-900"
                          />
                          <button
                            type="submit"
                            className="h-7 shrink-0 rounded-md bg-blue-600 px-2.5 text-[11.5px] font-semibold text-white hover:bg-blue-700"
                          >
                            存
                          </button>
                        </form>
                      )}
                    </td>

                    {/* Col 3: Daily Check-in (calm, single focus) */}
                    <td className="w-[140px] py-3.5 px-3 align-middle whitespace-nowrap">
                      {checkedToday ? (
                        <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-emerald-700 dark:text-emerald-400">
                          <CalendarCheck className="h-3.5 w-3.5" />
                          今日已签
                        </span>
                      ) : tracked ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => appStore.openMiniBrowser(entry.domain, entry.name || entry.domain)}
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-amber-50 px-2 text-[11.5px] font-semibold text-amber-800 ring-1 ring-amber-200/80 hover:bg-amber-100 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800/70"
                          >
                            <CalendarCheck className="h-3 w-3" />
                            去签到
                          </button>
                          <button
                            type="button"
                            onClick={() => appStore.markSiteCheckedIn(entry.domain, today)}
                            title="标记今日已签"
                            className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-emerald-50 hover:text-emerald-600 dark:hover:bg-emerald-950/50"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11.5px] text-slate-300 dark:text-slate-600">—</span>
                      )}
                    </td>

                    {/* Col 4: Primary 2 Actions + Quiet Overflow Menu */}
                    <td className="py-3.5 pl-2 pr-4 text-right align-middle whitespace-nowrap">
                      <div className="relative inline-flex items-center justify-end gap-1.5">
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
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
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
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-blue-50 px-2.5 text-[11.5px] font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
                          >
                            <Zap className="h-3 w-3" />
                            直调
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setOpenMenuDom(isMenuOpen ? null : entry.domain);
                          }}
                          aria-label={`更多操作 ${entry.name}`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </button>

                        {isMenuOpen && (
                          <div
                            onClick={(ev) => ev.stopPropagation()}
                            className="absolute right-0 top-8 z-30 w-40 rounded-xl border border-slate-200 bg-white py-1 text-left shadow-lg dark:border-slate-700 dark:bg-slate-900"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuDom(null);
                                appStore.openMiniBrowser(entry.domain, entry.name || entry.domain);
                              }}
                              className="flex w-full items-center gap-2 px-3 py-1.5 text-[12px] text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              <Monitor className="h-3.5 w-3.5 text-slate-400" />
                              站内开窗
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuDom(null);
                                appStore.openKeyTester(entry.domain, entry.name || entry.domain, baseOrigin, {
                                  model: firstKey?.model || entry.model,
                                  group: groupHint || undefined,
                                });
                              }}
                              className="flex w-full items-center gap-2 px-3 py-1.5 text-[12px] text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              <FlaskConical className="h-3.5 w-3.5 text-slate-400" />
                              深度测活 / 验真
                            </button>
                            {firstKey && (
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMenuDom(null);
                                  setQuickKeyDom(entry.domain);
                                  setQuickKeyText("");
                                }}
                                className="flex w-full items-center gap-2 px-3 py-1.5 text-[12px] text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
                              >
                                <KeyRound className="h-3.5 w-3.5 text-slate-400" />
                                再贴一把 Key
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuDom(null);
                                setEditingNoteDom(entry.domain);
                                setEditingNoteVal(displayNote);
                              }}
                              className="flex w-full items-center gap-2 px-3 py-1.5 text-[12px] text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              <Pencil className="h-3.5 w-3.5 text-slate-400" />
                              编辑备注 / 邀请码
                            </button>
                            {!tracked && (
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMenuDom(null);
                                  appStore.upsertVault({ ...entry, checkinSupported: true });
                                }}
                                className="flex w-full items-center gap-2 px-3 py-1.5 text-[12px] text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
                              >
                                <CalendarCheck className="h-3.5 w-3.5 text-slate-400" />
                                开启日签提醒
                              </button>
                            )}
                            <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuDom(null);
                                appStore.removeVault(entry.domain);
                                setSelectedDomains((prev) => prev.filter((d) => d !== entry.domain));
                              }}
                              className="flex w-full items-center gap-2 px-3 py-1.5 text-[12px] text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              移除站点
                            </button>
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Floating Multi-Select Dock (unified with 选站 Floating Compare Basket) */}
      {selectedEntries.length > 0 && (
        <div
          className={`fixed inset-x-2.5 z-40 pb-safe sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 sm:pb-0 ${
            compare.length > 0 ? "bottom-[72px] sm:bottom-[76px]" : "bottom-2.5 sm:bottom-4"
          }`}
        >
          {notice && (
            <div className="mb-2 flex justify-center">
              <div
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11.5px] font-medium shadow-md backdrop-blur-md ${
                  notice.ok
                    ? "border-emerald-200 bg-emerald-50/95 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/95 dark:text-emerald-200"
                    : "border-amber-200 bg-amber-50/95 text-amber-900 dark:border-amber-800 dark:bg-amber-950/95 dark:text-amber-200"
                }`}
              >
                {notice.ok ? <Check className="h-3.5 w-3.5 shrink-0" /> : <Sparkles className="h-3.5 w-3.5 shrink-0" />}
                <span>{notice.text}</span>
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
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 sm:min-h-0 sm:px-3 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
            >
              <Monitor className="h-3.5 w-3.5 shrink-0" />
              <span>同屏开窗{selectedEntries.length > 1 ? ` (${Math.min(4, selectedEntries.length)})` : ""}</span>
            </button>

            <button
              type="button"
              onClick={handleBatchAutoSyncSelected}
              disabled={selectedSyncingCount > 0}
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
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-100 sm:min-h-0 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300"
            >
              <CalendarCheck className="h-3.5 w-3.5 shrink-0" />
              <span>一键打卡</span>
            </button>

            {selectedWithKeyCount > 0 && (
              <button
                type="button"
                onClick={() => void handleBatchProbeSelected()}
                disabled={Boolean(batchProgress)}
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
