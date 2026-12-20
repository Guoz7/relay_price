import { type FormEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import {
  ApiError,
  runPoolChat,
  type PoolChatAttempt,
  type PoolChatChannel,
  type PoolChatMessage,
} from "../lib/api";
import { appStore, useAppStore, type VaultEntry } from "../lib/store";

export interface FreePoolQuickAddSeed {
  name?: string;
  baseUrl?: string;
  model?: string;
  protocol?: "openai" | "anthropic";
}

export interface FreePoolWorkbenchProps {
  quickAddSeed?: FreePoolQuickAddSeed | null;
  onConsumeSeed?: () => void;
}

interface PoolCandidate {
  id: string;
  domain: string;
  label: string;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  defaultProtocol: "openai" | "anthropic";
  tag?: string;
  isFreeTagged: boolean;
}

const FREE_HINT_RE = /(免费|公益|福利|签到|白嫖|0元|free|checkin|welfare|pool)/i;

function looksFreeCandidate(v: VaultEntry, kLabel?: string, kGroup?: string): boolean {
  if (v.checkinSupported) return true;
  if (v.tag && FREE_HINT_RE.test(v.tag)) return true;
  if (v.note && FREE_HINT_RE.test(v.note)) return true;
  if (v.name && FREE_HINT_RE.test(v.name)) return true;
  if (kLabel && FREE_HINT_RE.test(kLabel)) return true;
  if (kGroup && FREE_HINT_RE.test(kGroup)) return true;
  return false;
}

interface PoolStationStatus {
  ok: boolean;
  httpStatus: number;
  elapsedMs: number;
  error?: string;
  ts: number;
}

interface ChatEntry {
  id: string;
  role: "user" | "assistant";
  content: string;
  ok?: boolean;
  usedChannel?: {
    label: string;
    domain: string;
    modelName: string;
    protocol: "openai" | "anthropic";
  };
  returnedModel?: string | null;
  elapsedMs?: number;
  usage?: { inputTokens: number | null; outputTokens: number | null };
  attempts?: PoolChatAttempt[];
  error?: string;
}

interface PersistedPoolConfig {
  initialized: boolean;
  enabledIds: string[];
  orderIds: string[];
  modelOverrides: Record<string, string>;
  protocolOverrides: Record<string, "openai" | "anthropic">;
}

const LS_POOL_CFG = "rc_v2_free_pool_cfg_v1";
const MAX_ACTIVE_CHANNELS = 8;

const QUICK_PROMPTS: ReadonlyArray<string> = [
  "写一段 Python 并发爬虫防抖",
  "对比 Rust 与 Go 内存模型",
  "帮我润色一段产品介绍",
];

const DEFAULT_CFG: PersistedPoolConfig = {
  initialized: false,
  enabledIds: [],
  orderIds: [],
  modelOverrides: {},
  protocolOverrides: {},
};

function loadPoolConfig(): PersistedPoolConfig {
  try {
    const raw = localStorage.getItem(LS_POOL_CFG);
    if (!raw) return DEFAULT_CFG;
    const parsed = JSON.parse(raw) as Partial<PersistedPoolConfig>;
    return {
      initialized: Boolean(parsed.initialized),
      enabledIds: Array.isArray(parsed.enabledIds) ? parsed.enabledIds.filter((x) => typeof x === "string") : [],
      orderIds: Array.isArray(parsed.orderIds) ? parsed.orderIds.filter((x) => typeof x === "string") : [],
      modelOverrides:
        parsed.modelOverrides && typeof parsed.modelOverrides === "object" ? parsed.modelOverrides : {},
      protocolOverrides:
        parsed.protocolOverrides && typeof parsed.protocolOverrides === "object" ? parsed.protocolOverrides : {},
    };
  } catch {
    return DEFAULT_CFG;
  }
}

function savePoolConfig(cfg: PersistedPoolConfig): void {
  try {
    localStorage.setItem(LS_POOL_CFG, JSON.stringify(cfg));
  } catch {
    // ignore storage quota errors
  }
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback below
    }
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

function normalizePoolBaseUrl(raw: string): { baseUrl: string; domain: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withProto);
    if (!u.hostname || !u.hostname.includes(".")) {
      if (u.hostname !== "localhost") return null;
    }
    const cleanPath = u.pathname
      .replace(/\/+(v1\/)?(chat\/completions|messages|models)\/?$/i, "")
      .replace(/\/+$/, "");
    const baseUrl = `${u.origin}${cleanPath}`;
    return {
      baseUrl,
      domain: u.hostname.toLowerCase(),
    };
  } catch {
    return null;
  }
}

function extractCandidatesFromVault(vault: VaultEntry[]): PoolCandidate[] {
  const out: PoolCandidate[] = [];
  const seenKeyFingerprints = new Set<string>();

  for (const v of vault) {
    const domain = (v.domain || "").trim().toLowerCase();
    const baseUrl = (v.baseUrl || (domain ? `https://${domain}` : "")).trim();
    if (!baseUrl) continue;

    const validKeys = Array.isArray(v.keys)
      ? v.keys.filter((k) => Boolean(k && k.apiKey && k.apiKey.trim()))
      : [];

    if (validKeys.length > 0) {
      validKeys.forEach((k, idx) => {
        const apiKey = k.apiKey.trim();
        const fp = `${domain}::${apiKey}`;
        if (seenKeyFingerprints.has(fp)) return;
        seenKeyFingerprints.add(fp);
        const label =
          validKeys.length > 1 && k.label && k.label !== "默认 Key"
            ? `${v.name || domain} (${k.label})`
            : v.name || domain;
        out.push({
          id: `${domain}::${k.id || `k-${idx}`}`,
          domain,
          label,
          baseUrl,
          apiKey,
          defaultModel: (v.model || k.model || "deepseek-v4.1-flash").trim(),
          defaultProtocol: k.protocol === "anthropic" || v.protocol === "anthropic" ? "anthropic" : "openai",
          tag: v.tag,
          isFreeTagged: looksFreeCandidate(v, k.label, k.groupName),
        });
      });
    } else if (v.apiKey && v.apiKey.trim()) {
      const apiKey = v.apiKey.trim();
      const fp = `${domain}::${apiKey}`;
      if (seenKeyFingerprints.has(fp)) continue;
      seenKeyFingerprints.add(fp);
      out.push({
        id: `${domain}::primary`,
        domain,
        label: v.name || domain,
        baseUrl,
        apiKey,
        defaultModel: (v.model || "deepseek-v4.1-flash").trim(),
        defaultProtocol: v.protocol === "anthropic" ? "anthropic" : "openai",
        tag: v.tag,
        isFreeTagged: looksFreeCandidate(v),
      });
    }
  }

  return out;
}

function formatSec(ms?: number): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function generateLocalProxyScript(
  channels: PoolChatChannel[],
  includeRealKeys: boolean,
): string {
  const serialized = channels.map((ch, idx) => ({
    label: ch.label,
    baseUrl: ch.baseUrl.replace(/\/+$/, ""),
    apiKey: includeRealKeys ? ch.apiKey : `process.env.POOL_KEY_${idx + 1} || "YOUR_KEY_${idx + 1}"`,
    model: ch.modelName,
    protocol: ch.protocol || "openai",
  }));

  const entriesCode = serialized
    .map((item) => {
      const keyExpr = includeRealKeys ? JSON.stringify(item.apiKey) : item.apiKey;
      return `  {
    label: ${JSON.stringify(item.label)},
    baseUrl: ${JSON.stringify(item.baseUrl)},
    apiKey: ${keyExpr},
    model: ${JSON.stringify(item.model)},
    protocol: ${JSON.stringify(item.protocol)},
  }`;
    })
    .join(",\n");

  return `#!/usr/bin/env node
/**
 * RelayPrice 本地多公益站自动故障切换代理 (零依赖 Node.js 18+)
 * 启动: node free-pool-proxy.mjs
 * 客户端配置:
 *   Base URL : http://127.0.0.1:8787/v1
 *   API Key  : 启动时生成的本机令牌，或自行设置 PROXY_AUTH_TOKEN
 * 支持客户端: Claude Code / Cursor / Cherry Studio / OpenAI SDK
 */
import http from "node:http";
import { randomBytes } from "node:crypto";

const PORT = Number(process.env.PORT || 8787);
const configuredToken = process.env.PROXY_AUTH_TOKEN?.trim();
const token = configuredToken || randomBytes(24).toString("hex");
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 45000);

const CHANNELS = [
${entriesCode}
];

function buildUpstreamUrl(baseUrl, pathSuffix) {
  const clean = baseUrl.replace(/\\/+$/, "").replace(/\\/v1$/i, "");
  return \`\${clean}\${pathSuffix}\`;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function setCors(res, origin) {
  res.setHeader("Vary", "Origin");
  if (!origin || !/^http:\\/\\/(127\\.0\\.0\\.1|localhost)(:\\d+)?$/.test(origin)) return;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, x-api-key, anthropic-version");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
}

async function handleChatFailover(rawBody, res, isAnthropic) {
  let payload;
  try {
    payload = JSON.parse(rawBody || "{}");
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
    return;
  }

  const targetList = isAnthropic
    ? CHANNELS.filter((c) => c.protocol === "anthropic").concat(CHANNELS.filter((c) => c.protocol !== "anthropic"))
    : CHANNELS;

  const attempts = [];
  for (const ch of targetList) {
    const t0 = Date.now();
    const useAnthropic = isAnthropic && ch.protocol === "anthropic";
    const url = buildUpstreamUrl(ch.baseUrl, useAnthropic ? "/v1/messages" : "/v1/chat/completions");
    const body = JSON.stringify({ ...payload, model: ch.model || payload.model });
    const headers = useAnthropic
      ? { "Content-Type": "application/json", "x-api-key": ch.apiKey, "anthropic-version": "2023-06-01" }
      : { "Content-Type": "application/json", Authorization: \`Bearer \${ch.apiKey}\` };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const upstream = await fetch(url, { method: "POST", headers, body, signal: ctrl.signal });
      clearTimeout(timer);
      const ms = Date.now() - t0;

      if (upstream.ok) {
        console.log(\`[OK] \${ch.label} (\${ch.model}) HTTP \${upstream.status} in \${ms}ms\`);
        res.writeHead(upstream.status, {
          "Content-Type": upstream.headers.get("content-type") || "application/json",
          "X-Pool-Upstream": encodeURIComponent(ch.label),
          "X-Pool-Model": ch.model,
        });
        if (upstream.body) {
          for await (const chunk of upstream.body) res.write(chunk);
        }
        res.end();
        return;
      }

      const errText = (await upstream.text().catch(() => "")).slice(0, 180);
      attempts.push({ label: ch.label, status: upstream.status, ms, err: errText });
      console.warn(\`[FAILOVER] \${ch.label} HTTP \${upstream.status} (\${ms}ms) -> trying next\`);
    } catch (err) {
      clearTimeout(timer);
      const ms = Date.now() - t0;
      const msg = err?.name === "AbortError" ? "timeout" : String(err?.message || err);
      attempts.push({ label: ch.label, status: 0, ms, err: msg });
      console.warn(\`[FAILOVER] \${ch.label} \${msg} (\${ms}ms) -> trying next\`);
    }
  }

  res.writeHead(502, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: { message: "All free pool channels failed", attempts } }));
}

const server = http.createServer(async (req, res) => {
  setCors(res, req.headers.origin);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.headers.authorization !== \`Bearer \${token}\` && req.headers["x-api-key"] !== token) {
    res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": "Bearer" });
    res.end(JSON.stringify({ error: { message: "Missing or invalid local proxy token" } }));
    return;
  }

  const path = (req.url || "/").split("?")[0];
  if (path === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, channels: CHANNELS.length }));
    return;
  }

  if (req.method === "GET" && (path === "/v1/models" || path === "/models")) {
    const models = [...new Set(CHANNELS.map((c) => c.model).filter(Boolean))].map((id) => ({
      id,
      object: "model",
      owned_by: "relayprice-free-pool",
    }));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: models }));
    return;
  }

  if (req.method === "POST" && (path === "/v1/chat/completions" || path === "/chat/completions")) {
    const raw = await readBody(req);
    await handleChatFailover(raw, res, false);
    return;
  }

  if (req.method === "POST" && (path === "/v1/messages" || path === "/messages")) {
    const raw = await readBody(req);
    await handleChatFailover(raw, res, true);
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: { message: \`Unsupported endpoint: \${req.method} \${path}\` } }));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(\`RelayPrice Free Pool Proxy listening on http://127.0.0.1:\${PORT}/v1 (\${CHANNELS.length} channels)\`);
  if (!configuredToken) console.log(\`本机令牌（请勿分享）：\${token}\`);
  console.log(\`请求头示例：Authorization: Bearer <本机令牌> 或 x-api-key: <本机令牌>，可通过 PROXY_AUTH_TOKEN 指定令牌。\`);
});
`;
}

export function FreePoolWorkbench({ quickAddSeed, onConsumeSeed }: FreePoolWorkbenchProps = {}) {
  const { vault } = useAppStore();

  const candidates = useMemo(() => extractCandidatesFromVault(vault), [vault]);

  const [poolCfg, setPoolCfg] = useState<PersistedPoolConfig>(() => loadPoolConfig());

  // Sync persisted config whenever candidates change (auto-enable up to 8 on first use)
  useEffect(() => {
    setPoolCfg((prev) => {
      const candidateIds = candidates.map((c) => c.id);
      const validSet = new Set(candidateIds);
      const keptOrder = prev.orderIds.filter((id) => validSet.has(id));
      const newIds = candidateIds.filter((id) => !keptOrder.includes(id));
      const nextOrder = [...keptOrder, ...newIds];

      let nextEnabled = prev.enabledIds.filter((id) => validSet.has(id));
      let nextInit = prev.initialized;

      if (!prev.initialized && nextOrder.length > 0) {
        const freeIds = candidates.filter((c) => c.isFreeTagged).map((c) => c.id);
        nextEnabled = (freeIds.length > 0 ? freeIds : []).slice(0, MAX_ACTIVE_CHANNELS);
        nextInit = true;
      }

      if (
        nextInit === prev.initialized &&
        nextOrder.length === prev.orderIds.length &&
        nextOrder.every((id, i) => id === prev.orderIds[i]) &&
        nextEnabled.length === prev.enabledIds.length &&
        nextEnabled.every((id, i) => id === prev.enabledIds[i])
      ) {
        return prev;
      }

      const next: PersistedPoolConfig = {
        ...prev,
        initialized: nextInit,
        orderIds: nextOrder,
        enabledIds: nextEnabled,
      };
      savePoolConfig(next);
      return next;
    });
  }, [candidates]);

  const orderedCandidates = useMemo(() => {
    const map = new Map(candidates.map((c) => [c.id, c]));
    const list: PoolCandidate[] = [];
    for (const id of poolCfg.orderIds) {
      const item = map.get(id);
      if (item) {
        list.push(item);
        map.delete(id);
      }
    }
    for (const rest of map.values()) {
      list.push(rest);
    }
    return list;
  }, [candidates, poolCfg.orderIds]);

  const enabledSet = useMemo(() => new Set(poolCfg.enabledIds), [poolCfg.enabledIds]);

  const activeChannels: Array<{ candidate: PoolCandidate; channel: PoolChatChannel }> = useMemo(() => {
    return orderedCandidates
      .filter((c) => enabledSet.has(c.id))
      .slice(0, MAX_ACTIVE_CHANNELS)
      .map((c) => {
        const modelName = (poolCfg.modelOverrides[c.id] ?? c.defaultModel).trim() || "deepseek-v4.1-flash";
        const protocol = poolCfg.protocolOverrides[c.id] ?? c.defaultProtocol;
        return {
          candidate: c,
          channel: {
            id: c.id,
            label: c.label,
            baseUrl: c.baseUrl,
            apiKey: c.apiKey,
            modelName,
            protocol,
          },
        };
      });
  }, [orderedCandidates, enabledSet, poolCfg.modelOverrides, poolCfg.protocolOverrides]);

  // Quick-Add form state
  const [showQuickAdd, setShowQuickAdd] = useState(() => candidates.length === 0);
  const [addBaseUrl, setAddBaseUrl] = useState("");
  const [addApiKey, setAddApiKey] = useState("");
  const [addModel, setAddModel] = useState("deepseek-v4.1-flash");
  const [addLabel, setAddLabel] = useState("");
  const [addProtocol, setAddProtocol] = useState<"openai" | "anthropic">("openai");
  const [showAddKey, setShowAddKey] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addSuccessTip, setAddSuccessTip] = useState<string | null>(null);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);

  // Auto-open quick add when pool is completely empty
  useEffect(() => {
    if (candidates.length === 0) {
      setShowQuickAdd(true);
    }
  }, [candidates.length]);

  // Consume external quickAddSeed when user clicks "+ 接入聚合池" from directory
  useEffect(() => {
    if (!quickAddSeed) return;
    setShowQuickAdd(true);
    setAddBaseUrl(quickAddSeed.baseUrl || "");
    setAddLabel(quickAddSeed.name || "");
    setAddModel(quickAddSeed.model || "deepseek-v4.1-flash");
    setAddProtocol(quickAddSeed.protocol === "anthropic" ? "anthropic" : "openai");
    setAddApiKey("");
    setAddError(null);
    onConsumeSeed?.();
    requestAnimationFrame(() => {
      apiKeyInputRef.current?.focus();
    });
  }, [quickAddSeed, onConsumeSeed]);

  // Local proxy export collapsible state
  const [showProxyExport, setShowProxyExport] = useState(false);
  const [includeRealKeys, setIncludeRealKeys] = useState(false);
  const [copiedProxy, setCopiedProxy] = useState(false);

  // Chat state
  const [chatEntries, setChatEntries] = useState<ChatEntry[]>([]);
  const [inputText, setInputText] = useState("");
  const [sending, setSending] = useState(false);
  const [expandedAttempts, setExpandedAttempts] = useState<Record<string, boolean>>({});
  const [statusById, setStatusById] = useState<Record<string, PoolStationStatus>>({});
  const transcriptRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  }, [chatEntries, sending]);

  const updateCfg = (updater: (prev: PersistedPoolConfig) => PersistedPoolConfig) => {
    setPoolCfg((prev) => {
      const next = updater(prev);
      savePoolConfig(next);
      return next;
    });
  };

  const toggleStationEnabled = (id: string) => {
    updateCfg((prev) => {
      const exists = prev.enabledIds.includes(id);
      if (exists) {
        return {
          ...prev,
          initialized: true,
          enabledIds: prev.enabledIds.filter((x) => x !== id),
        };
      }
      if (prev.enabledIds.length >= MAX_ACTIVE_CHANNELS) {
        return prev;
      }
      return {
        ...prev,
        initialized: true,
        enabledIds: [...prev.enabledIds, id],
      };
    });
  };

  const moveStation = (id: string, direction: -1 | 1) => {
    updateCfg((prev) => {
      const ids = orderedCandidates.map((c) => c.id);
      const idx = ids.indexOf(id);
      const targetIdx = idx + direction;
      if (idx < 0 || targetIdx < 0 || targetIdx >= ids.length) return prev;
      const nextOrder = [...ids];
      const [moved] = nextOrder.splice(idx, 1);
      nextOrder.splice(targetIdx, 0, moved!);
      return {
        ...prev,
        initialized: true,
        orderIds: nextOrder,
      };
    });
  };

  const updateModelOverride = (id: string, model: string) => {
    updateCfg((prev) => ({
      ...prev,
      modelOverrides: { ...prev.modelOverrides, [id]: model },
    }));
  };

  const toggleProtocolOverride = (id: string, current: "openai" | "anthropic") => {
    const nextProto: "openai" | "anthropic" = current === "anthropic" ? "openai" : "anthropic";
    updateCfg((prev) => ({
      ...prev,
      protocolOverrides: { ...prev.protocolOverrides, [id]: nextProto },
    }));
  };

  const handleQuickAddSubmit = (e: FormEvent) => {
    e.preventDefault();
    setAddError(null);

    const parsed = normalizePoolBaseUrl(addBaseUrl);
    if (!parsed) {
      setAddError("请填写有效的公益站 Base URL（如 https://free.agentied.top）");
      return;
    }
    const cleanKey = addApiKey.trim();
    if (!cleanKey) {
      setAddError("请粘贴该公益站的 API Key（仅存本机密码本，调用时内存转发零落库）");
      return;
    }
    const cleanModel = addModel.trim() || "deepseek-v4.1-flash";
    const cleanName = addLabel.trim() || parsed.domain;

    const existingVault = vault.find((v) => v.domain.trim().toLowerCase() === parsed.domain);
    const keyId = `pool-${Date.now()}`;
    const existingKeys = Array.isArray(existingVault?.keys) ? existingVault.keys : [];
    const alreadyHasKey = existingKeys.some((k) => k.apiKey.trim() === cleanKey);

    appStore.upsertVault({
      domain: parsed.domain,
      name: cleanName,
      baseUrl: parsed.baseUrl,
      apiKey: cleanKey,
      model: cleanModel,
      protocol: addProtocol,
      note: existingVault?.note || "公益聚合池接入",
      tag: existingVault?.tag || "免费试",
      status: "using",
      accountEmail: existingVault?.accountEmail,
      accountUsername: existingVault?.accountUsername,
      accountSecret: existingVault?.accountSecret,
      loginMethod: existingVault?.loginMethod,
      checkinSupported: existingVault?.checkinSupported,
      lastCheckinDate: existingVault?.lastCheckinDate,
      keys: alreadyHasKey
        ? existingKeys
        : [
            {
              id: keyId,
              label: "公益池 Key",
              apiKey: cleanKey,
              model: cleanModel,
              protocol: addProtocol,
              createdAt: new Date().toISOString(),
            },
            ...existingKeys,
          ],
    });

    const targetCandidateId = alreadyHasKey
      ? `${parsed.domain}::${existingKeys.find((k) => k.apiKey.trim() === cleanKey)?.id || "k-primary"}`
      : `${parsed.domain}::${keyId}`;

    updateCfg((prev) => {
      const nextOrder = [targetCandidateId, ...prev.orderIds.filter((x) => x !== targetCandidateId)];
      const alreadyEnabled = prev.enabledIds.includes(targetCandidateId);
      const nextEnabled = alreadyEnabled
        ? prev.enabledIds
        : prev.enabledIds.length < MAX_ACTIVE_CHANNELS
          ? [targetCandidateId, ...prev.enabledIds]
          : prev.enabledIds;
      return {
        ...prev,
        initialized: true,
        orderIds: nextOrder,
        enabledIds: nextEnabled,
        modelOverrides: { ...prev.modelOverrides, [targetCandidateId]: cleanModel },
        protocolOverrides: { ...prev.protocolOverrides, [targetCandidateId]: addProtocol },
      };
    });

    setAddBaseUrl("");
    setAddApiKey("");
    setAddLabel("");
    setAddSuccessTip(`已将 ${cleanName} 存入密码本并加入聚合池`);
    setShowQuickAdd(false);
    setTimeout(() => setAddSuccessTip(null), 2600);
  };

  const sendMessage = async (rawPrompt: string) => {
    const prompt = rawPrompt.trim();
    if (!prompt || sending) return;

    if (activeChannels.length === 0) {
      setShowQuickAdd(true);
      setAddError("请先在左侧接入或勾选至少 1 个公益站，再发起站内直调");
      return;
    }

    const userEntry: ChatEntry = {
      id: `u-${Date.now()}`,
      role: "user",
      content: prompt,
    };

    const historyMessages: PoolChatMessage[] = [
      ...chatEntries
        .filter((m) => m.role === "user" || (m.role === "assistant" && m.ok && m.content))
        .slice(-10)
        .map((m) => ({ role: m.role, content: m.content })),
      { role: "user", content: prompt },
    ];

    setChatEntries((prev) => [...prev, userEntry]);
    setInputText("");
    setSending(true);

    const channelsSnapshot = activeChannels.map((a) => ({ ...a.channel }));
    const candidateIdByIndex = activeChannels.map((a) => a.candidate.id);
    const candidateMeta = activeChannels.map((a) => ({
      id: a.candidate.id,
      domain: a.candidate.domain,
      label: a.channel.label,
      modelName: a.channel.modelName,
    }));

    try {
      const res = await runPoolChat({
        channels: channelsSnapshot,
        messages: historyMessages,
        maxTokens: 1024,
      });

      const attempts = Array.isArray(res.attempts) ? res.attempts : [];

      // Update per-station status dots from attempts
      if (attempts.length > 0) {
        const now = Date.now();
        setStatusById((prev) => {
          const next = { ...prev };
          attempts.forEach((att, idx) => {
            const matched =
              candidateMeta.find(
                (m) =>
                  m.label === att.label &&
                  m.modelName === att.modelName &&
                  (!att.domain || m.domain === att.domain.toLowerCase()),
              ) ||
              candidateMeta.find((m) => m.label === att.label) ||
              (candidateIdByIndex[idx] ? { id: candidateIdByIndex[idx]! } : undefined);
            if (matched) {
              next[matched.id] = {
                ok: att.ok,
                httpStatus: att.httpStatus,
                elapsedMs: att.elapsedMs,
                error: att.error,
                ts: now,
              };
            }
          });
          return next;
        });
      }

      const assistantId = `a-${Date.now()}`;
      const failedAll = !res.ok;
      const assistantEntry: ChatEntry = {
        id: assistantId,
        role: "assistant",
        content: res.reply?.trim() || (failedAll ? res.message || res.error || "全部公益通道均调用失败，请展开下方切换轨迹排查 Key 或模型名。" : "（模型返回空内容）"),
        ok: res.ok,
        usedChannel: res.usedChannel,
        returnedModel: res.returnedModel,
        elapsedMs: res.elapsedMs,
        usage: res.usage,
        attempts,
        error: res.error || res.message,
      };
      setChatEntries((prev) => [...prev, assistantEntry]);
      if (failedAll && attempts.length > 0) {
        setExpandedAttempts((prev) => ({ ...prev, [assistantId]: true }));
      }
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "请求发送失败，请检查网络后重试";
      setChatEntries((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: "assistant",
          content: msg,
          ok: false,
          error: msg,
          attempts: [],
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void sendMessage(inputText);
    }
  };

  const proxyScript = useMemo(
    () =>
      generateLocalProxyScript(
        activeChannels.map((a) => a.channel),
        includeRealKeys,
      ),
    [activeChannels, includeRealKeys],
  );

  const handleCopyProxy = async () => {
    const ok = await copyTextSafe(proxyScript);
    if (ok) {
      setCopiedProxy(true);
      setTimeout(() => setCopiedProxy(false), 1800);
    }
  };

  const handleDownloadProxy = () => {
    const blob = new Blob([proxyScript], { type: "text/javascript;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "free-pool-proxy.mjs";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const renderStatusDot = (id: string) => {
    const st = statusById[id];
    if (!st) {
      return (
        <span
          className="inline-block h-2 w-2 shrink-0 rounded-full bg-slate-300 dark:bg-slate-600"
          title="尚未发起调用"
        />
      );
    }
    if (st.ok) {
      return (
        <span
          className="inline-block h-2 w-2 shrink-0 rounded-full bg-emerald-500"
          title={`最近成功 · HTTP ${st.httpStatus} · ${formatSec(st.elapsedMs)}`}
        />
      );
    }
    if (st.httpStatus === 429) {
      return (
        <span
          className="inline-block h-2 w-2 shrink-0 rounded-full bg-amber-500"
          title={`最近限速 · HTTP 429${st.error ? ` · ${st.error}` : ""}`}
        />
      );
    }
    return (
      <span
        className="inline-block h-2 w-2 shrink-0 rounded-full bg-rose-500"
        title={`最近失败 · HTTP ${st.httpStatus || "ERR"}${st.error ? ` · ${st.error}` : ""}`}
      />
    );
  };

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
      {/* LEFT COLUMN (5 cols): My Free Station Pool + Quick Add + Local Proxy Export */}
      <div className="min-w-0 space-y-2.5 lg:col-span-5">
        <section className="rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
          {/* Pool Header */}
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 dark:border-slate-800">
            <div className="flex min-w-0 items-center gap-1.5">
              <Zap className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
              <h2 className="truncate text-[13px] font-semibold text-slate-900 dark:text-white">
                我的公益聚合池
              </h2>
              <span className="shrink-0 rounded bg-blue-50 px-1.5 py-px font-mono text-[10.5px] font-semibold text-blue-700 tnum dark:bg-blue-950/60 dark:text-blue-300">
                {activeChannels.length}/{MAX_ACTIVE_CHANNELS}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowQuickAdd((v) => !v);
                setAddError(null);
              }}
              className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-blue-200/90 bg-blue-50/75 px-2 text-[11.5px] font-semibold text-blue-700 transition-colors hover:bg-blue-100/80 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
            >
              <Plus className="h-3 w-3 shrink-0" />
              <span>{showQuickAdd ? "收起表单" : "接入公益站"}</span>
            </button>
          </div>

          {addSuccessTip && (
            <div className="flex items-center gap-1.5 border-b border-emerald-100 bg-emerald-50/75 px-3 py-1.5 text-[11.5px] font-medium text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300">
              <Check className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{addSuccessTip}</span>
            </div>
          )}

          {/* Inline Quick-Add Form */}
          {showQuickAdd && (
            <form
              onSubmit={handleQuickAddSubmit}
              className="space-y-2 border-b border-slate-100 bg-slate-50/65 p-3 dark:border-slate-800 dark:bg-slate-950/45"
            >
              <div className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="font-semibold text-slate-800 dark:text-slate-100">
                  1 键粘贴接入任意公益站（自动存入加密密码本）
                </span>
                <div className="inline-flex shrink-0 items-center rounded-md bg-slate-200/75 p-0.5 text-[10.5px] dark:bg-slate-800">
                  {(["openai", "anthropic"] as const).map((proto) => (
                    <button
                      key={proto}
                      type="button"
                      onClick={() => setAddProtocol(proto)}
                      className={`rounded px-1.5 py-0.5 font-medium transition-colors ${
                        addProtocol === proto
                          ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-700 dark:text-white"
                          : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {proto === "openai" ? "OpenAI" : "Anthropic"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                <input
                  type="text"
                  value={addBaseUrl}
                  onChange={(e) => setAddBaseUrl(e.target.value)}
                  placeholder="Base URL（如 https://free.agentied.top）"
                  aria-label="公益站 Base URL"
                  className="h-8 min-w-0 rounded-lg border border-slate-200/90 bg-white px-2.5 font-mono text-[16px] text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white sm:col-span-2 sm:text-xs"
                />
                <div className="relative min-w-0 sm:col-span-2">
                  <input
                    ref={apiKeyInputRef}
                    type={showAddKey ? "text" : "password"}
                    value={addApiKey}
                    onChange={(e) => setAddApiKey(e.target.value)}
                    placeholder="API Key（sk-...，仅存本机）"
                    aria-label="API Key"
                    className="h-8 w-full rounded-lg border border-slate-200/90 bg-white pl-2.5 pr-8 font-mono text-[16px] text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white sm:text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAddKey((v) => !v)}
                    aria-label={showAddKey ? "隐藏 Key" : "显示 Key"}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  >
                    {showAddKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                <input
                  type="text"
                  value={addModel}
                  onChange={(e) => setAddModel(e.target.value)}
                  placeholder="模型名（如 deepseek-v4.1-flash）"
                  aria-label="模型名"
                  className="h-8 min-w-0 rounded-lg border border-slate-200/90 bg-white px-2.5 font-mono text-[16px] text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white sm:text-xs"
                />
                <input
                  type="text"
                  value={addLabel}
                  onChange={(e) => setAddLabel(e.target.value)}
                  placeholder="站点名称（可选）"
                  aria-label="站点名称"
                  className="h-8 min-w-0 rounded-lg border border-slate-200/90 bg-white px-2.5 text-[16px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white sm:text-xs"
                />
              </div>

              {addError && (
                <p className="flex items-center gap-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span>{addError}</span>
                </p>
              )}

              <button
                type="submit"
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 text-[12px] font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-blue-600 dark:hover:bg-blue-500"
              >
                <KeyRound className="h-3.5 w-3.5 shrink-0" />
                <span>保存进密码本并启用入池</span>
              </button>
            </form>
          )}

          {/* Pool Station Priority List */}
          {orderedCandidates.length === 0 ? (
            <div className="px-3.5 py-5 text-center">
              <p className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
                暂未从密码本检测到带 Key 的公益站
              </p>
              <p className="mt-1 text-[11.5px] text-slate-500 dark:text-slate-400">
                在上方粘贴任意公益站的 Base URL 与 API Key，或在「公益站目录」领 Key 后一键接入，最多支持 8 站自动轮换切流。
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {orderedCandidates.map((item, idx) => {
                const isEnabled = enabledSet.has(item.id);
                const activeRank = isEnabled
                  ? activeChannels.findIndex((a) => a.candidate.id === item.id) + 1
                  : null;
                const currentModel = poolCfg.modelOverrides[item.id] ?? item.defaultModel;
                const currentProto = poolCfg.protocolOverrides[item.id] ?? item.defaultProtocol;
                const atLimit = !isEnabled && activeChannels.length >= MAX_ACTIVE_CHANNELS;
                const st = statusById[item.id];

                return (
                  <div
                    key={item.id}
                    className={`flex flex-col gap-1.5 px-2.5 py-2 transition-colors ${
                      isEnabled
                        ? "bg-white dark:bg-slate-900"
                        : "bg-slate-50/55 opacity-70 dark:bg-slate-950/35"
                    }`}
                  >
                    {/* Top compact row: checkbox + priority + status dot + name + reorder */}
                    <div className="flex items-center justify-between gap-1.5">
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={isEnabled}
                          disabled={atLimit}
                          onChange={() => toggleStationEnabled(item.id)}
                          aria-label={`启用 ${item.label}`}
                          className="h-3.5 w-3.5 shrink-0 rounded accent-blue-600 disabled:cursor-not-allowed"
                        />
                        {activeRank ? (
                          <span className="shrink-0 rounded bg-blue-600 px-1 py-px font-mono text-[10px] font-bold text-white tnum">
                            #{activeRank}
                          </span>
                        ) : (
                          <span className="shrink-0 rounded bg-slate-200/80 px-1 py-px font-mono text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                            停
                          </span>
                        )}
                        {renderStatusDot(item.id)}
                        <span
                          className="truncate text-[12px] font-semibold text-slate-800 dark:text-slate-100"
                          title={`${item.label} · ${item.baseUrl}`}
                        >
                          {item.label}
                        </span>
                        {!item.isFreeTagged && (
                          <span
                            className="shrink-0 rounded bg-amber-50 px-1 py-px text-[9.5px] font-medium text-amber-700 ring-1 ring-amber-200/70 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70"
                            title="该密钥来自你的密码本且未标记免费/公益，开启前请确认是否可能消耗付费余额"
                          >
                            未标免费
                          </span>
                        )}
                        {st && (
                          <span
                            className={`shrink-0 font-mono text-[10px] font-medium tnum ${
                              st.ok
                                ? "text-emerald-600 dark:text-emerald-400"
                                : st.httpStatus === 429
                                  ? "text-amber-600 dark:text-amber-400"
                                  : "text-rose-600 dark:text-rose-400"
                            }`}
                          >
                            {st.httpStatus || "ERR"}
                          </span>
                        )}
                      </label>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => moveStation(item.id, -1)}
                          disabled={idx === 0}
                          title="提高故障切换优先级"
                          aria-label={`上移 ${item.label}`}
                          className="inline-flex h-6 w-6 items-center justify-center rounded border border-slate-200/80 bg-white text-slate-500 hover:border-blue-300 hover:text-blue-600 disabled:cursor-not-allowed disabled:opacity-35 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveStation(item.id, 1)}
                          disabled={idx === orderedCandidates.length - 1}
                          title="降低故障切换优先级"
                          aria-label={`下移 ${item.label}`}
                          className="inline-flex h-6 w-6 items-center justify-center rounded border border-slate-200/80 bg-white text-slate-500 hover:border-blue-300 hover:text-blue-600 disabled:cursor-not-allowed disabled:opacity-35 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {/* Second compact row: editable model input + protocol toggle pill */}
                    <div className="flex items-center gap-1.5 pl-5">
                      <input
                        type="text"
                        value={currentModel}
                        onChange={(e) => updateModelOverride(item.id, e.target.value)}
                        aria-label={`${item.label} 调用模型`}
                        placeholder="deepseek-v4.1-flash"
                        className="h-6 min-w-0 flex-1 rounded border border-slate-200/85 bg-slate-50/75 px-1.5 font-mono text-[16px] text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 sm:text-[11px]"
                      />
                      <button
                        type="button"
                        onClick={() => toggleProtocolOverride(item.id, currentProto)}
                        title="点击切换调用协议（OpenAI / Anthropic）"
                        className={`h-6 shrink-0 rounded px-1.5 text-[10.5px] font-semibold transition-colors ${
                          currentProto === "anthropic"
                            ? "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/80 hover:bg-indigo-100/80 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800/80"
                            : "bg-slate-100 text-slate-600 ring-1 ring-slate-200/80 hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700"
                        }`}
                      >
                        {currentProto === "anthropic" ? "Anthropic" : "OpenAI"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Footer hint */}
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/60 px-3 py-1.5 text-[10.5px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
            <span>
              {activeChannels.length > 1
                ? `按 #1 → #${activeChannels.length} 顺序自动故障切流（429 / 超时 / 5xx）`
                : "添加多站后按 #1 → #N 顺序自动故障切流（429 / 超时 / 5xx）"}
            </span>
            <span className="shrink-0 font-mono tnum">最多 8 站</span>
          </div>
        </section>

        {/* Collapsible Local Failover Proxy Export */}
        <section className="rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => setShowProxyExport((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-800/35"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <Terminal className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="truncate text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                导出本地多站故障切换代理（给 Claude Code / Cursor / Cherry Studio 用）
              </span>
            </div>
            {showProxyExport ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            )}
          </button>

          {showProxyExport && (
            <div className="space-y-2 border-t border-slate-100 p-3 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={includeRealKeys}
                    onChange={(e) => setIncludeRealKeys(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-emerald-600"
                  />
                  <span>写入真实 Key（仅在浏览器本机生成，绝不上传）</span>
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyProxy()}
                    disabled={activeChannels.length === 0}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-semibold text-slate-700 hover:border-blue-300 hover:text-blue-600 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    {copiedProxy ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>复制脚本</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadProxy}
                    disabled={activeChannels.length === 0}
                    className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-45"
                  >
                    <Download className="h-3 w-3" />
                    <span>下载 .mjs</span>
                  </button>
                </div>
              </div>

              <div className="rounded-lg bg-slate-950 p-2.5 text-[11px] text-slate-100">
                <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-slate-800 pb-1 font-mono text-[10.5px] text-slate-400">
                  <span>free-pool-proxy.mjs · Node.js 18+ 零依赖</span>
                  <span className="text-emerald-400">http://127.0.0.1:8787/v1</span>
                </div>
                <pre className="max-h-[210px] overflow-auto font-mono text-[10.5px] leading-relaxed text-slate-200">
                  <code>{proxyScript}</code>
                </pre>
              </div>

              <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                运行 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-700 dark:bg-slate-800 dark:text-slate-200">node free-pool-proxy.mjs</code>，外部客户端填同一个地址{" "}
                <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-700 dark:bg-slate-800 dark:text-slate-200">http://127.0.0.1:8787/v1</code>，API Key 填终端生成的本机令牌（重启会更换，可用 PROXY_AUTH_TOKEN 固定），即可自动跨 {Math.max(1, activeChannels.length)} 家公益站故障切换。
              </p>
            </div>
          )}
        </section>
      </div>

      {/* RIGHT COLUMN (7 cols): Direct In-Site Failover Chat Workbench */}
      <section className="flex min-w-0 flex-col rounded-xl border border-slate-200/85 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
        {/* Chat Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <h2 className="truncate text-[13px] font-semibold text-slate-900 dark:text-white">
              站内直接对话调用（自动故障切换）
            </h2>
            {activeChannels.length > 0 ? (
              <span className="hidden shrink-0 rounded bg-emerald-50 px-1.5 py-px text-[10.5px] font-medium text-emerald-700 ring-1 ring-emerald-200/75 sm:inline-flex dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/75">
                已就绪 {activeChannels.length} 站
              </span>
            ) : (
              <span className="shrink-0 rounded bg-amber-50 px-1.5 py-px text-[10.5px] font-medium text-amber-700 ring-1 ring-amber-200/75 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/75">
                待接入站点
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
              <ShieldCheck className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
              <span>内存转发 · 零落库</span>
            </span>
            {chatEntries.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setChatEntries([]);
                  setExpandedAttempts({});
                }}
                disabled={sending}
                className="inline-flex h-6 items-center gap-1 rounded border border-slate-200/90 bg-white px-2 text-[11px] font-medium text-slate-600 transition-colors hover:border-rose-200 hover:text-rose-600 disabled:opacity-45 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                <Trash2 className="h-3 w-3" />
                <span>清空对话</span>
              </button>
            )}
          </div>
        </div>

        {/* Chat Transcript */}
        <div
          ref={transcriptRef}
          className="min-h-[300px] max-h-[520px] flex-1 space-y-2.5 overflow-y-auto bg-slate-50/45 p-3 dark:bg-slate-950/35"
        >
          {chatEntries.length === 0 ? (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center text-center">
              <div className="max-w-md space-y-3">
                <div className="space-y-1">
                  <p className="text-[13.5px] font-semibold text-slate-800 dark:text-slate-100">
                    一个输入框，自动调度左侧 {activeChannels.length || "1–8"} 家公益站
                  </p>
                  <p className="text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                    按 #1 → #N 优先级顺次发起真实请求；若遇 429 限速、额度耗尽或超时，自动毫秒级切往下一站并完整展示每一步切流回执。
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {QUICK_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => {
                        if (activeChannels.length > 0) {
                          void sendMessage(prompt);
                        } else {
                          setInputText(prompt);
                          setShowQuickAdd(true);
                        }
                      }}
                      className="rounded-full border border-slate-200/90 bg-white px-3 py-1.5 text-[11.5px] font-medium text-slate-700 shadow-2xs transition-colors hover:border-blue-300 hover:bg-blue-50/50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:text-blue-300"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            chatEntries.map((entry) => {
              if (entry.role === "user") {
                return (
                  <div key={entry.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-xl rounded-tr-sm bg-blue-600 px-3 py-2 text-[13px] leading-relaxed text-white shadow-2xs whitespace-pre-wrap break-words">
                      {entry.content}
                    </div>
                  </div>
                );
              }

              const attempts = entry.attempts ?? [];
              const failedAttempts = attempts.filter((a) => !a.ok);
              const didFailover = Boolean(entry.ok && failedAttempts.length > 0 && entry.usedChannel);
              const isExpanded = Boolean(expandedAttempts[entry.id]);

              return (
                <div key={entry.id} className="flex justify-start">
                  <div
                    className={`w-full max-w-[94%] rounded-xl rounded-tl-sm border px-3 py-2.5 shadow-2xs ${
                      entry.ok === false
                        ? "border-rose-200/90 bg-rose-50/60 dark:border-rose-900/70 dark:bg-rose-950/30"
                        : "border-slate-200/85 bg-white dark:border-slate-800 dark:bg-slate-900"
                    }`}
                  >
                    {/* Transparent 1-line routing badge */}
                    {(entry.usedChannel || attempts.length > 0) && (
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-100 pb-1.5 text-[11px] dark:border-slate-800/80">
                        {didFailover && entry.usedChannel ? (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedAttempts((prev) => ({
                                ...prev,
                                [entry.id]: !prev[entry.id],
                              }))
                            }
                            className="inline-flex min-w-0 flex-wrap items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-left font-medium text-amber-800 ring-1 ring-amber-200/80 transition-colors hover:bg-amber-100/80 dark:bg-amber-950/55 dark:text-amber-300 dark:ring-amber-800/80"
                          >
                            <span className="truncate">
                              ⚡ 自动切流：
                              {failedAttempts
                                .map((f) => `${f.label || f.domain} HTTP ${f.httpStatus || "ERR"}`)
                                .join(" → ")}{" "}
                              → {entry.usedChannel.label || entry.usedChannel.domain} HTTP 200
                            </span>
                            <span className="shrink-0 font-mono text-[10.5px] opacity-80 tnum">
                              · {formatSec(entry.elapsedMs)}
                            </span>
                            {isExpanded ? (
                              <ChevronUp className="h-3 w-3 shrink-0" />
                            ) : (
                              <ChevronDown className="h-3 w-3 shrink-0" />
                            )}
                          </button>
                        ) : entry.usedChannel ? (
                          <button
                            type="button"
                            onClick={() =>
                              attempts.length > 0 &&
                              setExpandedAttempts((prev) => ({
                                ...prev,
                                [entry.id]: !prev[entry.id],
                              }))
                            }
                            className="inline-flex min-w-0 flex-wrap items-center gap-1 text-left font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                          >
                            <span className="truncate">
                              ✓ 实际响应：{entry.usedChannel.domain || entry.usedChannel.label} (
                              {entry.returnedModel || entry.usedChannel.modelName}) ·{" "}
                              {formatSec(entry.elapsedMs)}
                            </span>
                            {entry.usage &&
                              (entry.usage.inputTokens != null || entry.usage.outputTokens != null) && (
                                <span className="shrink-0 font-mono text-[10.5px] text-slate-400 tnum">
                                  · {entry.usage.inputTokens ?? 0}/{entry.usage.outputTokens ?? 0} tok
                                </span>
                              )}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedAttempts((prev) => ({
                                ...prev,
                                [entry.id]: !prev[entry.id],
                              }))
                            }
                            className="inline-flex items-center gap-1 font-medium text-rose-700 dark:text-rose-400"
                          >
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                            <span>全部 {attempts.length} 条通道调用失败（点此查看轨迹）</span>
                          </button>
                        )}
                      </div>
                    )}

                    {/* Collapsible Attempts Trace Table */}
                    {isExpanded && attempts.length > 0 && (
                      <div className="mb-2 overflow-x-auto rounded-lg border border-slate-200/80 bg-slate-50/80 dark:border-slate-800 dark:bg-slate-950/60">
                        <table className="w-full border-collapse text-left text-[11px] tnum">
                          <thead>
                            <tr className="border-b border-slate-200/75 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                              <th className="px-2 py-1 font-medium">#</th>
                              <th className="px-2 py-1 font-medium">站点</th>
                              <th className="px-2 py-1 font-medium">模型</th>
                              <th className="px-2 py-1 font-medium">状态</th>
                              <th className="px-2 py-1 text-right font-medium">耗时</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                            {attempts.map((att, i) => (
                              <tr key={`${entry.id}-att-${i}`}>
                                <td className="px-2 py-1 font-mono text-slate-400">{i + 1}</td>
                                <td className="px-2 py-1 font-medium text-slate-800 dark:text-slate-200">
                                  <span>{att.label || att.domain}</span>
                                  {att.error && (
                                    <div className="max-w-[240px] truncate text-[10px] font-normal text-rose-600 dark:text-rose-400">
                                      {att.error}
                                    </div>
                                  )}
                                </td>
                                <td className="px-2 py-1 font-mono text-[10.5px] text-slate-600 dark:text-slate-300">
                                  {att.modelName}
                                </td>
                                <td className="px-2 py-1">
                                  <span
                                    className={`inline-flex rounded px-1 py-px font-mono text-[10px] font-semibold ${
                                      att.ok
                                        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                        : att.httpStatus === 429
                                          ? "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                                          : "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                    }`}
                                  >
                                    {att.httpStatus || "ERR"}
                                  </span>
                                </td>
                                <td className="px-2 py-1 text-right font-mono text-slate-500">
                                  {formatSec(att.elapsedMs)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* Reply Body */}
                    <div
                      className={`whitespace-pre-wrap break-words text-[13px] leading-relaxed ${
                        entry.ok === false
                          ? "text-rose-800 dark:text-rose-200"
                          : "text-slate-800 dark:text-slate-100"
                      }`}
                    >
                      {entry.content}
                    </div>
                  </div>
                </div>
              );
            })
          )}

          {sending && (
            <div className="flex justify-start">
              <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200/85 bg-white px-3 py-2 text-[12px] text-slate-600 shadow-2xs dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                <span>
                  正在按 #1 → #{activeChannels.length} 优先级调度公益聚合池…
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Input Area */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage(inputText);
          }}
          className="space-y-2 border-t border-slate-100 p-2.5 sm:p-3 dark:border-slate-800"
        >
          <textarea
            rows={2}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
            placeholder={
              activeChannels.length > 0
                ? "输入问题，Enter 发送 / Shift+Enter 换行（自动按左侧公益池顺序故障切流）"
                : "请先在左侧接入至少 1 个公益站 Key，即可直接发起对话调用…"
            }
            aria-label="对话输入框"
            className="w-full resize-none rounded-lg border border-slate-200/90 bg-slate-50/70 px-2.5 py-2 text-[16px] leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white sm:text-xs"
          />

          <div className="space-y-1">
            {activeChannels.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 text-[10.5px] text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-slate-600 dark:text-slate-300">本次将按序调用：</span>
                {activeChannels.map(({ candidate, channel }, idx) => (
                  <span
                    key={candidate.id}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono ${
                      candidate.isFreeTagged
                        ? "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                        : "bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800"
                    }`}
                  >
                    <span>
                      #{idx + 1} {channel.label} ({channel.modelName})
                    </span>
                    {!candidate.isFreeTagged && <span>[付费自核]</span>}
                  </span>
                ))}
              </div>
            )}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>Key 仅在当次请求内存转发，绝不落库或写日志</span>
              </p>

            <div className="flex items-center gap-1.5">
              {chatEntries.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setChatEntries([]);
                    setExpandedAttempts({});
                  }}
                  disabled={sending}
                  className="inline-flex h-9 shrink-0 items-center justify-center rounded-lg border border-slate-200/90 bg-white px-2.5 text-[12px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-45 sm:h-8 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                >
                  清空对话
                </button>
              )}
              <button
                type="submit"
                disabled={sending || !inputText.trim()}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-[13px] font-semibold text-white shadow-2xs transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-45 sm:h-8 sm:w-auto sm:text-[12px]"
              >
                {sending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                <span>{sending ? "调度中…" : "发送调用"}</span>
              </button>
            </div>
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}
