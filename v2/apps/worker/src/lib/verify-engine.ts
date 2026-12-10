import {
  EDGE_L3_CONTEXT_BOUNDS,
  VERIFY_TIER_SPECS,
  computeHourBucketIso,
  normalizeCanonicalGroup,
  normalizeCanonicalModel,
  type BillingAuditV2,
  type ExecutableVerifyTierId,
  type FinalVerifyVerdict,
  type VerifyCheckReceiptV2,
  type VerifyProtocol,
  type VerifyReportV2,
  type VerifySuiteCheckId,
  type VerifySuiteRequest,
} from "@relay/shared";
import { type Env, isPrivateHost } from "../env.js";
import { sha256Hex, signVerifyReport } from "./report-signer.js";

const L012_TIMEOUT_MS = 12_000;
const L3_CONTEXT_TIMEOUT_MS = 16_000;
const L12_CONCURRENCY = 3;
const L3_CONCURRENCY = 2;
const MAX_UPSTREAM_BYTES = 65_536;
const MAX_MODELS_CATALOG_BYTES = 524_288;
const MODELS_INFLATION_THRESHOLD = 800;
const QUOTA_PER_UNIT = 500_000;
const DEFAULT_TTL_HOURS = 24;
const FAIL_FAST_HTTP = new Set([0, 401, 402, 403, 404]);
const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.azure.internal",
  "metadata",
  "nip.io",
  "sslip.io",
  "xip.io",
  "localtest.me",
  "lvh.me",
]);

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".intranet",
  ".lan",
  ".home",
  ".corp",
  ".localdomain",
  ".home.arpa",
  ".nip.io",
  ".sslip.io",
  ".xip.io",
  ".localtest.me",
  ".lvh.me",
];

const NON_STANDARD_IP_LABEL_RE = /^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i;

/** Fallback reference USD rates per 1M tokens (derived from platform canonical baselines). */
const OFFICIAL_USD_RATES: Record<string, { inUsd: number; outUsd: number; cacheUsd: number }> = {
  "claude-sonnet-5-5": { inUsd: 2.0, outUsd: 10.0, cacheUsd: 0.1 },
  "claude-opus-5-5": { inUsd: 4.0, outUsd: 20.0, cacheUsd: 0.2 },
  "claude-haiku-5-5": { inUsd: 0.8, outUsd: 4.0, cacheUsd: 0.08 },
  "claude-fable-5-2": { inUsd: 1.25, outUsd: 6.25, cacheUsd: 0.125 },
  "claude-sonnet-4-6": { inUsd: 3.0, outUsd: 15.0, cacheUsd: 0.3 },
  "claude-sonnet-4-5": { inUsd: 3.0, outUsd: 15.0, cacheUsd: 0.3 },
  "claude-opus-4-5": { inUsd: 5.0, outUsd: 25.0, cacheUsd: 0.5 },
  "gpt-6-astra": { inUsd: 10.0, outUsd: 50.0, cacheUsd: 1.0 },
  "gpt-6.1-sol": { inUsd: 2.0, outUsd: 10.0, cacheUsd: 0.1 },
  "gpt-6.2-sol": { inUsd: 2.0, outUsd: 10.0, cacheUsd: 0.1 },
  "gpt-5.4": { inUsd: 2.5, outUsd: 10.0, cacheUsd: 0.25 },
  "gpt-4o": { inUsd: 2.5, outUsd: 10.0, cacheUsd: 1.25 },
  "gpt-4o-mini": { inUsd: 0.15, outUsd: 0.6, cacheUsd: 0.075 },
  "deepseek-v4.1-flash": { inUsd: 0.15, outUsd: 0.6, cacheUsd: 0.003 },
  "deepseek-v3.2": { inUsd: 0.28, outUsd: 0.4, cacheUsd: 0.028 },
  "deepseek-chat": { inUsd: 0.27, outUsd: 1.1, cacheUsd: 0.07 },
  "deepseek-r1": { inUsd: 0.55, outUsd: 2.19, cacheUsd: 0.14 },
  "deepseek-reasoner": { inUsd: 0.55, outUsd: 2.19, cacheUsd: 0.14 },
  "gemini-4-carbon": { inUsd: 2.0, outUsd: 10.0, cacheUsd: 0.1 },
  "gemini-2.5-pro": { inUsd: 1.25, outUsd: 10.0, cacheUsd: 0.31 },
  "gemini-2.5-flash": { inUsd: 0.15, outUsd: 0.6, cacheUsd: 0.0375 },
};

export interface VerifySuiteExecutionError {
  status: number;
  message: string;
}

export class VerifyEngineError extends Error implements VerifySuiteExecutionError {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "VerifyEngineError";
    this.status = status;
  }
}

export function resolveVerifyProtocol(
  protocol: VerifyProtocol,
  model: string,
): Exclude<VerifyProtocol, "auto"> {
  if (protocol && protocol !== "auto") {
    return protocol;
  }
  const m = String(model || "").trim().toLowerCase().split("/").pop() ?? "";
  if (m.includes("claude") || m.includes("fable")) return "anthropic";
  if (m.includes("gemini")) return "gemini";
  if (/^(?:gpt-6|gpt-5|o3|o4|codex)/.test(m)) return "openai-response";
  return "openai";
}

// ---------------------------------------------------------------------------
// Strict SSRF & Secret Redaction
// ---------------------------------------------------------------------------

function extractRawAuthorityHost(rawUrl: string): string {
  const withoutScheme = rawUrl.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  const authority = (withoutScheme.split(/[/?#]/)[0] ?? "").trim();
  const afterAt = authority.includes("@") ? authority.slice(authority.lastIndexOf("@") + 1) : authority;
  if (afterAt.startsWith("[")) {
    const end = afterAt.indexOf("]");
    return end >= 0 ? afterAt.slice(0, end + 1) : afterAt;
  }
  return afterAt.replace(/:\d*$/, "");
}

function isBlockedOrPrivateHost(hostname: string, rawHost: string): boolean {
  const h = hostname.toLowerCase().trim().replace(/\.$/, "");
  const raw = rawHost.toLowerCase().trim().replace(/\.$/, "");

  if (!h || h.length > 253) return true;
  if (isPrivateHost(h)) return true;

  // Reject all IPv6 literals and colons/brackets (covers [::1], [::ffff:127.0.0.1], [fe80::1], etc.)
  if (/[\[\]:]/.test(h) || /[\[\]:]/.test(raw)) return true;
  if (!/^[a-z0-9.-]+$/.test(h)) return true;

  const labels = h.split(".");
  if (labels.length < 2) return true;
  if (labels.some((l) => !l || l.length > 63 || l.startsWith("-") || l.endsWith("-"))) return true;

  if (BLOCKED_HOSTNAMES.has(h) || BLOCKED_HOST_SUFFIXES.some((s) => h.endsWith(s))) {
    return true;
  }

  // Block raw non-standard IP tricks (hex 0x7f000001, integer 2130706433, octal 0177.0.0.1, shorthand 127.1)
  if (raw) {
    const rawLabels = raw.split(".");
    if (rawLabels.every((l) => NON_STANDARD_IP_LABEL_RE.test(l))) {
      if (rawLabels.length !== 4) return true;
      if (rawLabels.some((l) => /^0x/i.test(l) || (l.length > 1 && l.startsWith("0")))) return true;
    }
  }

  // Standard 4-octet IPv4 checks beyond basic isPrivateHost (multicast, CGNAT, TEST-NET, reserved)
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    const c = Number(ipv4[3]);
    const d = Number(ipv4[4]);
    if ([a, b, c, d].some((oct) => oct < 0 || oct > 255)) return true;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true;
    if (a === 203 && b === 0 && c === 113) return true;
  } else if (/^\d+$/.test(labels[labels.length - 1] ?? "")) {
    return true;
  }

  return false;
}

function validatePublicHttpUrl(raw: string, label: string): { url: URL; cleanOriginPath: string } {
  const s = String(raw || "").trim();
  if (!s || s.length > 300 || /\s/.test(s)) {
    throw new VerifyEngineError(`${label} 格式无效或长度超限`, 400);
  }
  if (!/^https?:\/\//i.test(s)) {
    throw new VerifyEngineError(`${label} 必须是完整的 HTTP 或 HTTPS URL`, 400);
  }

  let parsed: URL;
  try {
    parsed = new URL(s);
  } catch {
    throw new VerifyEngineError(`${label} 不是合法 URL`, 400);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new VerifyEngineError(`${label} 仅支持 HTTP/HTTPS 协议`, 400);
  }
  if (parsed.username || parsed.password) {
    throw new VerifyEngineError(`${label} 禁止包含 URL 用户名或密码凭证`, 400);
  }
  if (parsed.hash) {
    throw new VerifyEngineError(`${label} 禁止包含 URL Fragment`, 400);
  }

  const rawHost = extractRawAuthorityHost(s);
  if (isBlockedOrPrivateHost(parsed.hostname, rawHost)) {
    throw new VerifyEngineError(`安全策略拦截：${label} 禁止探测内网、回环或非标准 IP 地址`, 403);
  }

  const path = parsed.pathname.replace(/\/+$/, "");
  if (!/^[A-Za-z0-9._~/%-]*$/.test(path)) {
    throw new VerifyEngineError(`${label} 包含非法路径字符`, 400);
  }

  return {
    url: parsed,
    cleanOriginPath: `${parsed.protocol}//${parsed.host.toLowerCase()}${path}`,
  };
}

export function validateAndNormalizeBaseUrl(rawBaseUrl: string): { url: URL; cleanBase: string } {
  const { url } = validatePublicHttpUrl(rawBaseUrl, "baseUrl");
  if (url.search) {
    throw new VerifyEngineError("baseUrl 禁止包含查询参数", 400);
  }
  let path = url.pathname.replace(/\/+$/, "");
  path = path.replace(/\/v1\/(?:messages|chat\/completions|responses|models)$/i, "");
  path = path.replace(/\/v1beta(?:\/models(?:\/[^/]*)?)?$/i, "");
  path = path.replace(/\/v1$/i, "");
  return {
    url,
    cleanBase: `${url.protocol}//${url.host.toLowerCase()}${path}`,
  };
}

export function validateAndNormalizeProbeUrl(rawProbeUrl: string): string {
  const { url, cleanOriginPath } = validatePublicHttpUrl(rawProbeUrl, "balanceProbeUrl");
  return `${cleanOriginPath}${url.search}`;
}

export function redactSecrets(text: string, secrets: ReadonlyArray<string | undefined | null>): string {
  let out = String(text ?? "");
  const explicit = new Set<string>();
  for (const raw of secrets) {
    if (typeof raw !== "string") continue;
    const s = raw.trim();
    if (s.length >= 4) {
      explicit.add(s);
      try {
        const enc = encodeURIComponent(s);
        if (enc.length >= 4 && enc !== s) explicit.add(enc);
      } catch {
        // ignore encode errors
      }
    }
  }
  for (const s of [...explicit].sort((a, b) => b.length - a.length)) {
    out = out.split(s).join("[REDACTED]");
  }
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]");
  out = out.replace(/\bsk-[A-Za-z0-9._-]{8,}\b/g, "sk-[REDACTED]");
  out = out.replace(/(x-api-key["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]");
  out = out.replace(/(x-goog-api-key["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]");
  out = out.replace(/(cookie["']?\s*[:=]\s*["']?)[^\s;,"']{8,}/gi, "$1[REDACTED]");
  return out;
}

// ---------------------------------------------------------------------------
// Mulberry32 Seeded PRNG & Challenge Generators / Graders (1:1 with verify.js)
// ---------------------------------------------------------------------------

const U32_MOD = 4294967296;
const TOKEN_ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function fnv1a(str: string): number {
  const s = String(str ?? "");
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function deriveSeed(seed: number, id: string): number {
  return (fnv1a(id) ^ (Number(seed) >>> 0)) >>> 0;
}

export class Rng {
  private a: number;

  constructor(seed: number) {
    this.a = Number(seed) >>> 0;
  }

  u32(): number {
    this.a = (this.a + 0x6d2b79f5) >>> 0;
    let t = this.a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }

  int(n: number): number {
    return Math.floor((this.u32() * n) / U32_MOD);
  }

  range(lo: number, hi: number): number {
    return lo + this.int(hi - lo + 1);
  }

  pick<T>(arr: readonly T[]): T {
    return arr[this.int(arr.length)]!;
  }

  shuffle<T>(arr: readonly T[]): T[] {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = this.int(i + 1);
      const t = a[i]!;
      a[i] = a[j]!;
      a[j] = t;
    }
    return a;
  }

  token(n: number): string {
    let s = "";
    for (let i = 0; i < n; i++) {
      s += TOKEN_ALPHA[this.int(TOKEN_ALPHA.length)]!;
    }
    return s;
  }
}

export interface FingerprintChallenge {
  kind: "fingerprint";
  nonce: string;
  prompt: string;
  answer: number;
}

export interface ThinkingChallenge {
  kind: "thinking";
  nonce: string;
  q1: string;
  q2: string;
  answer1: number;
  answer2: number;
}

export interface ToolChallenge {
  kind: "tool";
  name: string;
  regionKey: string;
  codeKey: string;
  enumValues: string[];
  region: string;
  code: number;
  description: string;
  message: string;
}

export interface CacheChallenge {
  kind: "cache";
  session: string;
  prefix: string;
  q1: string;
  q2: string;
  answer1: string;
  answer2: string;
  estTokens: number;
}

export interface IqTraceChallenge {
  kind: "iq_trace";
  nonce: string;
  steps: string[];
  program: string;
  prompt: string;
  answer: { a: number; b: number; c: number; checksum: number };
}

type LogicClue =
  | { t: "pos"; p: number; a: number; v: number }
  | { t: "neg"; p: number; a: number; v: number }
  | { t: "link"; a: number; v: number; b: number; w: number }
  | { t: "notlink"; a: number; v: number; b: number; w: number };

export interface IqLogicChallenge {
  kind: "iq_logic";
  nonce: string;
  names: string[];
  attrs: string[];
  values: string[][];
  clues: LogicClue[];
  solution: Record<string, Record<string, string>>;
  hidden: number[];
  prompt: string;
}

export interface IqConstraintsChallenge {
  kind: "iq_constraints";
  nonce: string;
  listKey: string;
  countKey: string;
  n: number;
  letter: string;
  order: "ascending" | "descending";
  topic: string;
  prompt: string;
}

export interface ContextHopChallenge {
  kind: "context_hop";
  nonce: string;
  start: string;
  chain: [string, string, string, string];
  answer: string;
  decoys: string[];
  records: number;
  contextTokens: number;
  depthPct: number[];
  estTokens: number;
  prompt: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad3(n: number): string {
  return String(n).padStart(3, "0");
}

function uniqueTokens(r: Rng, n: number, len: number, prefix: string): string[] {
  const out: string[] = [];
  while (out.length < n) {
    const t = prefix + r.token(len);
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

export function genFingerprint(seed: number): FingerprintChallenge {
  const r = new Rng(seed);
  const a = r.range(31, 97);
  const b = r.range(31, 97);
  const c = r.range(101, 899);
  const nonce = r.token(6);
  const tpl = r.int(3);
  let prompt: string;
  if (tpl === 0) {
    prompt = `Ticket ${nonce}. Compute (${a} * ${b}) - ${c}. Reply with the single integer only, no explanation.`;
  } else if (tpl === 1) {
    prompt = `[${nonce}] What is ${a} times ${b}, minus ${c}? Answer with one integer only, no explanation.`;
  } else {
    prompt = `Evaluate ${a}*${b}-${c} for request ${nonce}. Output only the resulting integer.`;
  }
  return { kind: "fingerprint", nonce, prompt, answer: a * b - c };
}

export function genThinking(seed: number): ThinkingChallenge {
  const r = new Rng(seed);
  const x = r.range(13, 49);
  const y = r.range(13, 49);
  const z = r.range(11, 99);
  const d = r.range(3, 19);
  const nonce = r.token(6);
  const answer1 = x * y + z;
  return {
    kind: "thinking",
    nonce,
    q1: `Compute (${x} * ${y}) + ${z}. Reply with the integer only. [ref ${nonce}]`,
    q2: `Add ${d} to your previous integer result. Reply with the integer only.`,
    answer1,
    answer2: answer1 + d,
  };
}

const TOOL_VERBS = ["lookup", "fetch", "resolve", "query", "verify", "inspect"] as const;
const TOOL_NOUNS = ["audit", "ledger", "route", "invoice", "shipment", "ticket", "quota"] as const;
const TOOL_REGION_KEYS = ["region", "zone", "market", "area"] as const;
const TOOL_CODE_KEYS = ["code", "serial", "ref_id", "ticket_no"] as const;
const TOOL_REGIONS = ["CN", "US", "DE", "JP", "SG", "BR", "FR", "KR", "IN", "GB", "CA", "AU"] as const;

export function genTool(seed: number): ToolChallenge {
  const r = new Rng(seed);
  const verb = r.pick(TOOL_VERBS);
  const noun = r.pick(TOOL_NOUNS);
  const suffix = r.token(4).toLowerCase();
  const regionKey = r.pick(TOOL_REGION_KEYS);
  const codeKey = r.pick(TOOL_CODE_KEYS);
  const enumValues = r.shuffle(TOOL_REGIONS).slice(0, 3);
  const region = enumValues[r.int(3)]!;
  const code = r.range(1000, 99999);
  const name = `${verb}_${noun}_${suffix}`;
  return {
    kind: "tool",
    name,
    regionKey,
    codeKey,
    enumValues,
    region,
    code,
    description: `${verb[0]!.toUpperCase()}${verb.slice(1)} a ${noun} verification record by ${regionKey} and numeric ${codeKey}.`,
    message: `Call the tool ${name} with ${regionKey}="${region}" and ${codeKey}=${code}. Do not answer in plain text.`,
  };
}

const CACHE_DUTIES = [
  "UTF-8 JSON framing",
  "monotonic request IDs",
  "latency accounting in milliseconds",
  "non-negative token usage fields",
  "deterministic error codes",
  "idempotent retry headers",
  "per-tenant rate ceilings",
  "signed audit trails",
] as const;

export function genCache(seed: number): CacheChallenge {
  const r = new Rng(seed);
  const session = r.token(8);
  const lines = [
    `You are a strict compliance auditor reviewing API relay technical specifications (audit session ${session}).`,
    "Memorize the following numbered policy clauses and answer ONLY with the requested clause route code.",
  ];
  const codes: string[] = [];
  for (let i = 1; i <= 52; i++) {
    const code = `R-${r.token(5)}`;
    const duties = r.shuffle(CACHE_DUTIES);
    codes.push(code);
    lines.push(`Clause ${pad3(i)}: Relay gateway route ${code} enforces ${duties[0]} and ${duties[1]}.`);
  }
  const t1 = r.range(1, 52);
  let t2 = r.range(1, 51);
  if (t2 >= t1) t2 += 1;
  const prefix = lines.join("\n");
  const q = (t: number) => `What is the route code for Clause ${pad3(t)}? Reply with the code only.`;
  return {
    kind: "cache",
    session,
    prefix,
    q1: q(t1),
    q2: q(t2),
    answer1: codes[t1 - 1]!,
    answer2: codes[t2 - 1]!,
    estTokens: Math.ceil(prefix.length / 4),
  };
}

const TRACE_VARS = ["a", "b", "c"] as const;
const TRACE_KINDS = ["muladd", "xor", "branch", "addmod", "mulmod", "xorconst"] as const;

export function genIqTrace(seed: number): IqTraceChallenge {
  const r = new Rng(seed);
  const nonce = r.token(6);
  const st: Record<"a" | "b" | "c", number> = {
    a: r.range(1, 99),
    b: r.range(1, 99),
    c: r.range(1, 99),
  };
  const code = [`a = ${st.a}`, `b = ${st.b}`, `c = ${st.c}`];
  const kinds = r.shuffle(TRACE_KINDS);
  kinds.forEach((kind, idx) => {
    const vs = r.shuffle(TRACE_VARS);
    const x = vs[0]!;
    const y = vs[1]!;
    const z = vs[2]!;
    const m = r.range(97, 997);
    const k = r.range(2, 9);
    code.push(`# step ${idx + 1}`);
    if (kind === "muladd") {
      code.push(`${x} = (${x} * ${k} + ${y}) % ${m}`);
      st[x] = (st[x] * k + st[y]) % m;
    } else if (kind === "xor") {
      code.push(`${x} = ${x} ^ ${y}`);
      st[x] = st[x] ^ st[y];
    } else if (kind === "branch") {
      const k2 = r.range(11, 99);
      code.push(
        `if ${x} > ${y}:`,
        `    ${z} = (${z} + ${k2}) % ${m}`,
        "else:",
        `    ${z} = (${z} * ${k} + 1) % ${m}`,
      );
      st[z] = st[x] > st[y] ? (st[z] + k2) % m : (st[z] * k + 1) % m;
    } else if (kind === "addmod") {
      code.push(`${x} = (${x} + ${y} + ${z} + ${k}) % ${m}`);
      st[x] = (st[x] + st[y] + st[z] + k) % m;
    } else if (kind === "mulmod") {
      code.push(`${x} = (${x} * ${y} + ${k}) % ${m}`);
      st[x] = (st[x] * st[y] + k) % m;
    } else {
      const k3 = r.range(1, 255);
      code.push(`${x} = (${x} ^ ${k3}) % ${m}`);
      st[x] = (st[x] ^ k3) % m;
    }
  });
  code.push("checksum = a ^ b ^ c");
  const program = code.join("\n");
  const answer = { a: st.a, b: st.b, c: st.c, checksum: st.a ^ st.b ^ st.c };
  const prompt =
    `Trace ${nonce}. Execute this Python program exactly (integer arithmetic, % is modulo, ^ is bitwise XOR) ` +
    `and report the final values.\n\n${program}\n\nYou may think briefly, but the last line of your reply must be ` +
    `exactly one JSON object: {"a": <int>, "b": <int>, "c": <int>, "checksum": <int>}`;
  return { kind: "iq_trace", nonce, steps: kinds, program, prompt, answer };
}

const LOGIC_NAMES = [
  "Alice",
  "Bruno",
  "Chen",
  "Dara",
  "Emil",
  "Farah",
  "Goro",
  "Hana",
  "Ivan",
  "Jade",
  "Kofi",
  "Lena",
  "Mateo",
  "Nora",
  "Omar",
  "Priya",
] as const;

const LOGIC_ATTRS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["color", ["red", "blue", "green", "yellow", "purple", "orange", "white", "black"]],
  ["pet", ["cat", "dog", "parrot", "rabbit", "turtle", "hamster", "goldfish", "lizard"]],
  ["drink", ["tea", "coffee", "milk", "juice", "water", "cocoa", "soda", "kefir"]],
  ["city", ["Oslo", "Lima", "Pune", "Kyoto", "Accra", "Quito", "Turin", "Hanoi"]],
  ["sport", ["tennis", "rowing", "chess", "boxing", "judo", "golf", "fencing", "cycling"]],
];

let perms4Cache: number[][] | null = null;

export function perms4(): number[][] {
  if (!perms4Cache) {
    const out: number[][] = [];
    for (let a = 0; a < 4; a++) {
      for (let b = 0; b < 4; b++) {
        for (let c = 0; c < 4; c++) {
          for (let d = 0; d < 4; d++) {
            if (new Set([a, b, c, d]).size === 4) out.push([a, b, c, d]);
          }
        }
      }
    }
    perms4Cache = out;
  }
  return perms4Cache;
}

function clueHolds(cl: LogicClue, p3: readonly [number[], number[], number[]]): boolean {
  if (cl.t === "pos") return p3[cl.a]![cl.p] === cl.v;
  if (cl.t === "neg") return p3[cl.a]![cl.p] !== cl.v;
  const q = p3[cl.a]!.indexOf(cl.v);
  return cl.t === "link" ? p3[cl.b]![q] === cl.w : p3[cl.b]![q] !== cl.w;
}

function clueLevel(cl: LogicClue): number {
  return cl.t === "pos" || cl.t === "neg" ? cl.a : Math.max(cl.a, cl.b);
}

export function solveLogic(clues: readonly LogicClue[]): { count: number; solution: [number, number, number] | null } {
  const P = perms4();
  const byLevel: [LogicClue[], LogicClue[], LogicClue[]] = [[], [], []];
  for (const cl of clues) byLevel[clueLevel(cl)]!.push(cl);
  let count = 0;
  let solution: [number, number, number] | null = null;
  for (let i = 0; i < P.length; i++) {
    const p0 = P[i]!;
    if (!byLevel[0].every((cl) => clueHolds(cl, [p0, p0, p0]))) continue;
    for (let j = 0; j < P.length; j++) {
      const p1 = P[j]!;
      if (!byLevel[1].every((cl) => clueHolds(cl, [p0, p1, p1]))) continue;
      for (let k = 0; k < P.length; k++) {
        const p2 = P[k]!;
        if (byLevel[2].every((cl) => clueHolds(cl, [p0, p1, p2]))) {
          count += 1;
          if (!solution) solution = [i, j, k];
        }
      }
    }
  }
  return { count, solution };
}

function clueText(
  cl: LogicClue,
  names: readonly string[],
  attrs: readonly string[],
  values: ReadonlyArray<readonly string[]>,
): string {
  if (cl.t === "pos") return `${names[cl.p]}'s ${attrs[cl.a]} is ${values[cl.a]![cl.v]}.`;
  if (cl.t === "neg") return `${names[cl.p]}'s ${attrs[cl.a]} is not ${values[cl.a]![cl.v]}.`;
  const head = `The person whose ${attrs[cl.a]} is ${values[cl.a]![cl.v]}`;
  return cl.t === "link"
    ? `${head} also has ${attrs[cl.b]} ${values[cl.b]![cl.w]}.`
    : `${head} does not have ${attrs[cl.b]} ${values[cl.b]![cl.w]}.`;
}

export function genIqLogic(seed: number): IqLogicChallenge {
  const r = new Rng(seed);
  const nonce = r.token(6);
  const names = r.shuffle(LOGIC_NAMES).slice(0, 4);
  const catIdx = r.shuffle([0, 1, 2, 3, 4]).slice(0, 3);
  const attrs = catIdx.map((i) => LOGIC_ATTRS[i]![0]);
  const values: string[][] = [];
  for (const i of catIdx) values.push(r.shuffle(LOGIC_ATTRS[i]![1]).slice(0, 4));
  const P = perms4();
  const sol = [r.int(24), r.int(24), r.int(24)];
  const hid = sol.map((i) => P[i]!);
  let cands: Array<[number, number, number]> = [];
  for (let i = 0; i < 24; i++) {
    for (let j = 0; j < 24; j++) {
      for (let k = 0; k < 24; k++) {
        cands.push([i, j, k]);
      }
    }
  }
  const holds = (cl: LogicClue, c: [number, number, number]) =>
    clueHolds(cl, [P[c[0]]!, P[c[1]]!, P[c[2]]!]);

  const clues: LogicClue[] = [];
  for (let guard = 0; cands.length > 1 && guard < 400; guard++) {
    const roll = r.int(10);
    let cl: LogicClue;
    if (roll < 1) {
      const p = r.int(4);
      const a = r.int(3);
      cl = { t: "pos", p, a, v: hid[a]![p]! };
    } else if (roll < 4) {
      const p = r.int(4);
      const a = r.int(3);
      let v = r.int(3);
      if (v >= hid[a]![p]!) v += 1;
      cl = { t: "neg", p, a, v };
    } else {
      const a = r.int(3);
      let b = r.int(2);
      if (b >= a) b += 1;
      const v = r.int(4);
      const q = hid[a]!.indexOf(v);
      if (roll < 7) {
        cl = { t: "link", a, v, b, w: hid[b]![q]! };
      } else {
        let w = r.int(3);
        if (w >= hid[b]![q]!) w += 1;
        cl = { t: "notlink", a, v, b, w };
      }
    }
    const next = cands.filter((c) => holds(cl, c));
    if (next.length < cands.length) {
      clues.push(cl);
      cands = next;
    }
  }
  while (cands.length > 1) {
    let added: LogicClue | null = null;
    for (let a = 0; a < 3 && !added; a++) {
      for (let p = 0; p < 4 && !added; p++) {
        const expectedVal = hid[a]![p]!;
        if (cands.some((c) => P[c[a]!]![p] !== expectedVal)) {
          added = { t: "pos", p, a, v: expectedVal };
        }
      }
    }
    if (!added) break;
    clues.push(added);
    cands = cands.filter((c) => holds(added!, c));
  }
  const ordered = r.shuffle(clues.map((_, i) => i)).map((i) => clues[i]!);
  const solution: Record<string, Record<string, string>> = {};
  for (let p = 0; p < 4; p++) {
    const row: Record<string, string> = {};
    for (let a = 0; a < 3; a++) {
      row[attrs[a]!] = values[a]![hid[a]![p]!]!;
    }
    solution[names[p]!] = row;
  }
  const lines = [
    `Logic puzzle ${nonce}. Four people (${names.join(", ")}) each have exactly one ${attrs[0]}, one ${attrs[1]} and one ${attrs[2]}. No two people share the same value of any attribute.`,
  ];
  for (let a = 0; a < 3; a++) {
    lines.push(`Possible ${attrs[a]} values: ${values[a]!.join(", ")}.`);
  }
  lines.push("Clues:");
  ordered.forEach((cl, i) => lines.push(`${i + 1}. ${clueText(cl, names, attrs, values)}`));
  const shape = `{"${names[0]}": {"${attrs[0]}": "...", "${attrs[1]}": "...", "${attrs[2]}": "..."}, ...}`;
  lines.push(
    "Exactly one assignment satisfies every clue. You may reason briefly, but the last line of your reply must be " +
      `exactly one JSON object mapping all four people to their attributes, shaped like ${shape}`,
  );
  return { kind: "iq_logic", nonce, names, attrs, values, clues: ordered, solution, hidden: sol, prompt: lines.join("\n") };
}

const IFE_TOPICS = ["animals", "fruits", "tools", "musical instruments", "vegetables", "sports", "pieces of furniture", "birds"] as const;
const IFE_KEY_A = ["items", "words", "entries", "picks", "terms"] as const;
const IFE_KEY_B = ["count", "total", "size", "n"] as const;
const IFE_LETTERS = ["a", "e", "i", "o", "r", "s", "t", "n"] as const;

export function genIqConstraints(seed: number): IqConstraintsChallenge {
  const r = new Rng(seed);
  const nonce = r.token(6);
  const tag = r.token(3).toLowerCase();
  const listKey = `${r.pick(IFE_KEY_A)}_${tag}`;
  const countKey = `${r.pick(IFE_KEY_B)}_${tag}`;
  const n = r.range(4, 6);
  const letter = r.pick(IFE_LETTERS);
  const order = r.int(2) === 0 ? "ascending" : "descending";
  const topic = r.pick(IFE_TOPICS);
  const cmp = order === "ascending" ? "longer" : "shorter";
  const prompt =
    `Task ${nonce}. Return ONLY a JSON object that satisfies ALL of these rules:\n` +
    `1. The object has exactly two keys: "${listKey}" and "${countKey}".\n` +
    `2. "${listKey}" is an array of exactly ${n} single lowercase English words (letters a-z only) naming ${topic}, and "${countKey}" is the integer ${n}.\n` +
    `3. No word may contain the letter "${letter}".\n` +
    `4. The words must be in strictly ${order} order of length (every word ${cmp} than the previous one).\n` +
    "Do not add any other text.";
  return { kind: "iq_constraints", nonce, listKey, countKey, n, letter, order, topic, prompt };
}

const LOG_SVCS = ["billing", "router", "auth", "cache", "quota", "ingest", "search", "notify"] as const;
const LOG_LVLS = ["INFO", "INFO", "INFO", "DEBUG", "WARN"] as const;
const LOG_MSGS = [
  "upstream latency {n}ms within budget",
  "cache warm completed in {n}ms",
  "retry budget {n} remaining",
  "rotated {n} signing credentials",
  "flushed {n} metric points",
  "queue depth settled at {n}",
  "gc pause {n}ms",
  "accepted {n} requests from edge pool",
  "evicted {n} stale sessions",
  "replica lag {n}ms",
] as const;
const LOG_SECTIONS = ["gateway", "billing", "scheduler", "storage", "edge", "observability", "identity", "network"] as const;

export function clampEdgeContextTokens(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return EDGE_L3_CONTEXT_BOUNDS.def;
  return Math.min(EDGE_L3_CONTEXT_BOUNDS.max, Math.max(EDGE_L3_CONTEXT_BOUNDS.min, Math.floor(raw)));
}

export function genContextHop(seed: number, contextTokens: number = EDGE_L3_CONTEXT_BOUNDS.def): ContextHopChallenge {
  const r = new Rng(seed);
  const nonce = r.token(6);
  const clampedTokens = clampEdgeContextTokens(contextTokens);
  const budget = clampedTokens * 4;
  const filler: string[] = [];
  let chars = 0;
  let sec = r.range(0, 21600);
  let part = 0;
  while (chars < budget - 700) {
    let line: string;
    if (filler.length % 120 === 0) {
      part += 1;
      const secName = r.pick(LOG_SECTIONS);
      line = `=== Section ${part}: ${secName} runbook export ===`;
    } else {
      sec += r.range(1, 9);
      const ts = `2026-11-27T${pad2(Math.floor(sec / 3600) % 24)}:${pad2(Math.floor(sec / 60) % 60)}:${pad2(sec % 60)}Z`;
      const svc = r.pick(LOG_SVCS);
      const inst = r.range(1, 9);
      const lvl = r.pick(LOG_LVLS);
      const req = r.token(6);
      const msg = r.pick(LOG_MSGS);
      const num = r.range(1, 999);
      line = `${ts} ${svc}-${inst} ${lvl} req=${req} ${msg.replace("{n}", String(num))}`;
    }
    filler.push(line);
    chars += line.length + 1;
  }
  const total = filler.length;
  const keys = uniqueTokens(r, 12, 6, "PTR-");
  const finals = uniqueTokens(r, 4, 8, "FINAL_CODE_");
  const answer = finals[0]!;
  const needles: Array<{ pos: number; ord: number; text: string }> = [];
  const add = (pos: number, text: string) => needles.push({ pos, ord: needles.length, text });
  const realLines = [
    `[registry] pointer ${keys[0]} resolves to ${keys[1]}`,
    `[registry] pointer ${keys[1]} resolves to ${keys[2]}`,
    `[registry] pointer ${keys[2]} resolves to ${answer}`,
  ];
  add(Math.floor((total * 15) / 100), realLines[0]!);
  add(Math.floor((total * 52) / 100), realLines[1]!);
  add(Math.floor((total * 87) / 100), realLines[2]!);
  for (let d = 0; d < 3; d++) {
    const chain = [keys[3 + d * 3]!, keys[4 + d * 3]!, keys[5 + d * 3]!, finals[1 + d]!];
    for (let h = 0; h < 3; h++) {
      const pos = r.range(1, Math.max(1, total - 1));
      add(pos, `[registry] pointer ${chain[h]} resolves to ${chain[h + 1]}`);
    }
  }
  needles.sort((x, y) => x.pos - y.pos || x.ord - y.ord);
  const body: string[] = [];
  let ni = 0;
  for (let i = 0; i < total; i++) {
    while (ni < needles.length && needles[ni]!.pos === i) body.push(needles[ni++]!.text);
    body.push(filler[i]!);
  }
  while (ni < needles.length) body.push(needles[ni++]!.text);
  const header =
    `Operations log export ${nonce} (${total} records). Records of the form "pointer X resolves to Y" mean that X resolves to Y.`;
  const question =
    `Question: start from pointer ${keys[0]} and follow the pointer records until you reach a value that begins with ` +
    "FINAL_CODE_. Reply with that final value only.";
  const prompt = [header, "", ...body, "", question].join("\n");
  return {
    kind: "context_hop",
    nonce,
    start: keys[0]!,
    chain: [keys[0]!, keys[1]!, keys[2]!, answer],
    answer,
    decoys: finals.slice(1),
    records: total,
    contextTokens: clampedTokens,
    depthPct: realLines.map((t) => Math.floor((prompt.indexOf(t) * 100) / Math.max(1, prompt.length))),
    estTokens: Math.ceil(prompt.length / 4),
    prompt,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Response Parsing & Graders
// ---------------------------------------------------------------------------

export function hasInt(text: string, n: number): boolean {
  return new RegExp(`\\b${Number(n)}\\b`).test(String(text ?? ""));
}

export function extractJsonObject(text: string): Record<string, unknown> | null {
  const full = String(text ?? "");
  const s = full.length > 8000 ? full.slice(full.length - 8000) : full;
  let last: Record<string, unknown> | null = null;
  let tries = 0;
  let i = 0;
  while (i < s.length && tries < 64) {
    if (s[i] !== "{") {
      i += 1;
      continue;
    }
    tries += 1;
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let j = i; j < s.length; j++) {
      const c = s[j]!;
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') {
        inStr = true;
      } else if (c === "{") {
        depth += 1;
      } else if (c === "}") {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end < 0) {
      i += 1;
      continue;
    }
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(s.slice(i, end + 1));
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      last = parsed as Record<string, unknown>;
      i = end + 1;
    } else {
      i += 1;
    }
  }
  return last;
}

function own(obj: unknown, k: string): obj is Record<string, unknown> {
  return Boolean(obj) && typeof obj === "object" && !Array.isArray(obj) && Object.prototype.hasOwnProperty.call(obj, k);
}

function findKey(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  const want = key.toLowerCase();
  for (const k of Object.keys(rec)) {
    if (k.trim().toLowerCase() === want) return rec[k];
  }
  return null;
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

export function gradeIqTrace(
  ch: IqTraceChallenge,
  text: string,
): { status: "pass" | "warn" | "fail"; correct: number; total: number; parsed: boolean } {
  const obj = extractJsonObject(text);
  let correct = 0;
  for (const k of ["a", "b", "c", "checksum"] as const) {
    const v = obj && own(obj, k) ? obj[k] : null;
    if (typeof v === "number" && Number.isFinite(v) && v === ch.answer[k]) {
      correct += 1;
    }
  }
  const status = correct === 4 ? "pass" : correct === 3 ? "warn" : "fail";
  return { status, correct, total: 4, parsed: Boolean(obj) };
}

export function gradeIqLogic(
  ch: IqLogicChallenge,
  text: string,
): { status: "pass" | "warn" | "fail"; correct: number; total: number; parsed: boolean; wrong: string[] } {
  const obj = extractJsonObject(text);
  let correct = 0;
  const wrong: string[] = [];
  for (const name of ch.names) {
    const row = findKey(obj, name);
    for (const attr of ch.attrs) {
      const got = findKey(row, attr);
      const exp = ch.solution[name]?.[attr] ?? "";
      if (typeof got === "string" && got.trim().toLowerCase() === exp.toLowerCase()) {
        correct += 1;
      } else {
        wrong.push(`${name}.${attr}`);
      }
    }
  }
  const total = ch.names.length * ch.attrs.length;
  const status = correct === total ? "pass" : correct * 4 >= total * 3 ? "warn" : "fail";
  return { status, correct, total, parsed: Boolean(obj), wrong };
}

export function gradeIqConstraints(
  ch: IqConstraintsChallenge,
  text: string,
): { status: "pass" | "warn" | "fail"; passed: number; total: number; parsed: boolean; broken: string[] } {
  const obj = extractJsonObject(text);
  const keysOk = Boolean(obj) && Object.keys(obj!).length === 2 && own(obj, ch.listKey) && own(obj, ch.countKey);
  const rawList = obj && own(obj, ch.listKey) && Array.isArray(obj[ch.listKey]) ? (obj[ch.listKey] as unknown[]) : null;
  const words = rawList && rawList.every((w): w is string => typeof w === "string" && /^[a-z]+$/.test(w)) ? rawList : null;
  const count = obj && own(obj, ch.countKey) ? obj[ch.countKey] : null;
  const lengthOk = Boolean(words) && words!.length === ch.n && typeof count === "number" && Number.isFinite(count) && count === ch.n;
  const letterOk = Boolean(words) && words!.length > 0 && words!.every((w) => !w.includes(ch.letter));
  let orderOk = Boolean(words) && words!.length >= 2;
  if (orderOk && words) {
    for (let i = 1; i < words.length; i++) {
      const d = words[i]!.length - words[i - 1]!.length;
      if (ch.order === "ascending" ? d <= 0 : d >= 0) {
        orderOk = false;
      }
    }
  }
  const rules: Array<[string, boolean]> = [
    ["keys", keysOk],
    ["exact_length", lengthOk],
    ["forbidden_letter", letterOk],
    ["length_order", orderOk],
  ];
  const passed = rules.filter((r) => r[1]).length;
  const status = passed === 4 ? "pass" : passed === 3 ? "warn" : "fail";
  return {
    status,
    passed,
    total: 4,
    parsed: Boolean(obj),
    broken: rules.filter((r) => !r[1]).map((r) => r[0]),
  };
}

export function gradeContextHop(
  ch: ContextHopChallenge,
  text: string,
  promptTokens: number | null,
): {
  status: "pass" | "warn" | "fail";
  found: boolean;
  decoyHit: string | null;
  promptTokens: number | null;
  tokenFlag: "truncation" | "inflation" | null;
} {
  const t = String(text ?? "");
  const found = t.includes(ch.answer);
  const decoyHit = ch.decoys.find((d) => t.includes(d)) ?? null;
  const pt = isNonNegInt(promptTokens) && promptTokens > 0 ? promptTokens : null;
  let tokenFlag: "truncation" | "inflation" | null = null;
  if (pt !== null) {
    if (pt * 100 < ch.estTokens * 55) tokenFlag = "truncation";
    else if (pt * 100 > ch.estTokens * 220) tokenFlag = "inflation";
  }
  const status = found && !decoyHit ? (tokenFlag ? "warn" : "pass") : "fail";
  return { status, found, decoyHit, promptTokens: pt, tokenFlag };
}

// ---------------------------------------------------------------------------
// Model Normalization, Protocol Payloads & Extractors
// ---------------------------------------------------------------------------

export function normalizeModelId(s: string | null | undefined): string {
  let x = String(s ?? "").toLowerCase().trim();
  x = x.replace(/^models\//, "").split("/").pop() ?? "";
  x = x.replace(/^(?:[a-z]{2}\.)?anthropic\./, "");
  x = x.replace(/[@:_\s]+/g, "-").replace(/\./g, "-");
  let prev: string;
  do {
    prev = x;
    x = x.replace(/-v\d+-\d+$/, "");
    x = x.replace(/-\d{4}-\d{2}-\d{2}$/, "");
    x = x.replace(/-(?:preview|exp)(?:-\d{2}-\d{2})?$/, "");
    x = x.replace(/-(?:\d{6,8}|latest|thinking)$/, "");
  } while (x !== prev);
  return x;
}

export function modelEchoMatches(requested: string, returned: string | null | undefined): boolean {
  if (!returned) return false;
  const a = normalizeModelId(requested);
  const b = normalizeModelId(returned);
  return Boolean(a) && a === b;
}

const CATALOG_PREFIX_TAG_RE = /^\s*(?:\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）)\s*/;
const CATALOG_SUFFIX_TAG_RE = /\s*(?:\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）)\s*$/;

function normalizeCatalogAlias(name: string, foldDots: boolean): string {
  let n = String(name || "").trim();
  if (!n) return "";
  for (let i = 0; i < 3; i++) {
    const n2 = n.replace(CATALOG_PREFIX_TAG_RE, "").replace(CATALOG_SUFFIX_TAG_RE, "");
    if (n2 === n) break;
    n = n2;
  }
  n = n.toLowerCase().trim().replace(/^models\//, "");
  if (n.includes("/")) n = n.split("/").pop() ?? n;
  n = n.replace(/^(?:[a-z]{2}\.)?anthropic\./, "");
  n = n.replace(/[\s_:]+/g, "-").replace(/-{2,}/g, "-").replace(/^-|-$/g, "");
  if (foldDots) {
    n = n.replace(/\./g, "-").replace(/-{2,}/g, "-").replace(/^-|-$/g, "");
  }
  return n;
}

export function extractCatalogModelIds(data: unknown): string[] {
  let items: unknown[] = [];
  if (Array.isArray(data)) {
    items = data;
  } else if (data && typeof data === "object") {
    const rec = data as Record<string, unknown>;
    if (Array.isArray(rec.data)) items = rec.data;
    else if (rec.data && typeof rec.data === "object" && Array.isArray((rec.data as Record<string, unknown>).data)) {
      items = (rec.data as Record<string, unknown>).data as unknown[];
    } else if (Array.isArray(rec.models)) {
      items = rec.models;
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    let mid = "";
    if (typeof item === "string") {
      mid = item.trim();
    } else if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      for (const key of ["id", "model_name", "name", "model"]) {
        const val = obj[key];
        if (typeof val === "string" && val.trim()) {
          mid = val.trim();
          break;
        }
      }
    }
    if (mid && !seen.has(mid)) {
      seen.add(mid);
      out.push(mid);
    }
  }
  return out;
}

export function matchModelInCatalog(
  rawModel: string,
  canonicalModel: string,
  availableModels: readonly string[],
): { hit: boolean; matchedModelId: string | null; matchType: "exact" | "case_insensitive" | "alias" | "none" } {
  const cleaned = availableModels.map((m) => m.trim()).filter(Boolean);
  if (!cleaned.length) return { hit: false, matchedModelId: null, matchType: "none" };

  const raw = rawModel.trim();
  const canon = canonicalModel.trim();

  for (const mid of cleaned) {
    if (mid === raw) return { hit: true, matchedModelId: mid, matchType: "exact" };
  }
  const rawLower = raw.toLowerCase();
  for (const mid of cleaned) {
    if (mid.toLowerCase() === rawLower) return { hit: true, matchedModelId: mid, matchType: "case_insensitive" };
  }
  const aliasSet = new Set([canon.toLowerCase(), normalizeModelId(raw)].filter(Boolean));
  for (const mid of cleaned) {
    if (aliasSet.has(mid.toLowerCase())) return { hit: true, matchedModelId: mid, matchType: "alias" };
  }
  const wantCanon = new Set(
    [raw, canon].map((x) => normalizeCatalogAlias(x, false)).filter(Boolean),
  );
  for (const mid of cleaned) {
    if (wantCanon.has(normalizeCatalogAlias(mid, false))) {
      return { hit: true, matchedModelId: mid, matchType: "alias" };
    }
  }
  const wantFolded = new Set(
    [raw, canon, normalizeModelId(raw)].map((x) => normalizeCatalogAlias(x, true)).filter(Boolean),
  );
  for (const mid of cleaned) {
    if (wantFolded.has(normalizeCatalogAlias(mid, true)) || wantFolded.has(normalizeModelId(mid))) {
      return { hit: true, matchedModelId: mid, matchType: "alias" };
    }
  }
  return { hit: false, matchedModelId: null, matchType: "none" };
}

export function tamperSignature(sig: string): string {
  const s = String(sig || "");
  if (!s) return "INVALID_TAMPERED_SIGNATURE";
  const mid = Math.floor(s.length / 2);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    const k = B64_CHARS.indexOf(c);
    out += i >= mid - 4 && i < mid + 4 && k >= 0 ? B64_CHARS[(k + 17) % 64]! : c;
  }
  return out === s ? `${s.slice(0, -1)}${s.endsWith("A") ? "B" : "A"}` : out;
}

export function classifyTamper(
  status: number,
  data: unknown,
): "accepted" | "rejected" | "rejected_other" | "inconclusive" {
  if (status >= 200 && status < 300) return "accepted";
  if (!status || status === 429 || status >= 500) return "inconclusive";
  const msg = JSON.stringify(data ?? {}).toLowerCase();
  if (status === 400 && /signature|thinking|invalid/.test(msg)) return "rejected";
  return "rejected_other";
}

function authHeaders(protocol: Exclude<VerifyProtocol, "auto">, apiKey: string): Record<string, string> {
  if (protocol === "anthropic") {
    return {
      "x-api-key": apiKey,
      Authorization: `Bearer ${apiKey}`,
      "anthropic-version": "2023-06-01",
    };
  }
  if (protocol === "gemini") {
    return { "x-goog-api-key": apiKey };
  }
  return { Authorization: `Bearer ${apiKey}` };
}

function endpointUrl(
  base: string,
  protocol: Exclude<VerifyProtocol, "auto">,
  model: string,
  stream = false,
): string {
  if (protocol === "anthropic") return `${base}/v1/messages`;
  if (protocol === "openai-response") return `${base}/v1/responses`;
  if (protocol === "gemini") {
    const cleanModel = encodeURIComponent(String(model || "").replace(/^models\//, ""));
    return stream
      ? `${base}/v1beta/models/${cleanModel}:streamGenerateContent?alt=sse`
      : `${base}/v1beta/models/${cleanModel}:generateContent`;
  }
  return `${base}/v1/chat/completions`;
}

function textPayload(
  protocol: Exclude<VerifyProtocol, "auto">,
  model: string,
  prompt: string,
  maxTokens: number,
): Record<string, unknown> {
  if (protocol === "anthropic") {
    return { model, max_tokens: maxTokens, temperature: 0, messages: [{ role: "user", content: prompt }] };
  }
  if (protocol === "openai-response") {
    return { model, max_output_tokens: Math.max(maxTokens, 400), input: prompt };
  }
  if (protocol === "gemini") {
    return {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0, maxOutputTokens: Math.max(maxTokens, 1024) },
    };
  }
  return { model, max_tokens: Math.max(maxTokens, 512), temperature: 0, messages: [{ role: "user", content: prompt }] };
}

function extractText(protocol: Exclude<VerifyProtocol, "auto">, data: unknown): string {
  if (!data || typeof data !== "object") return "";
  const d = data as Record<string, unknown>;
  if (protocol === "anthropic" && Array.isArray(d.content)) {
    return d.content
      .filter((b): b is Record<string, unknown> => Boolean(b) && typeof b === "object" && (b as Record<string, unknown>).type === "text")
      .map((b) => (typeof b.text === "string" ? b.text : ""))
      .join("\n")
      .trim();
  }
  if (protocol === "gemini") {
    const cand = Array.isArray(d.candidates) ? (d.candidates[0] as Record<string, unknown> | undefined) : undefined;
    const content = cand?.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    return parts
      .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === "object" && !(p as Record<string, unknown>).thought && typeof (p as Record<string, unknown>).text === "string")
      .map((p) => p.text as string)
      .join("\n")
      .trim();
  }
  if (protocol === "openai-response") {
    if (typeof d.output_text === "string" && d.output_text) return d.output_text.trim();
    const parts: string[] = [];
    for (const item of Array.isArray(d.output) ? d.output : []) {
      if (item && typeof item === "object" && (item as Record<string, unknown>).type === "message") {
        const content = (item as Record<string, unknown>).content;
        if (Array.isArray(content)) {
          for (const c of content) {
            if (c && typeof c === "object" && typeof (c as Record<string, unknown>).text === "string") {
              parts.push((c as Record<string, unknown>).text as string);
            }
          }
        }
      }
    }
    return parts.join("\n").trim();
  }
  const ch = Array.isArray(d.choices) ? (d.choices[0] as Record<string, unknown> | undefined) : undefined;
  const msg = ch?.message as Record<string, unknown> | undefined;
  return typeof msg?.content === "string" ? msg.content.trim() : "";
}

function parseArgs(raw: unknown): unknown {
  if (typeof raw !== "string") return raw == null ? null : raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export function extractToolCall(
  protocol: Exclude<VerifyProtocol, "auto">,
  data: unknown,
): { name: string | null; args: unknown } {
  if (!data || typeof data !== "object") return { name: null, args: null };
  const d = data as Record<string, unknown>;
  if (protocol === "anthropic") {
    const arr = Array.isArray(d.content) ? d.content : [];
    const tu = arr.find((b): b is Record<string, unknown> => Boolean(b) && typeof b === "object" && (b as Record<string, unknown>).type === "tool_use");
    return tu ? { name: typeof tu.name === "string" ? tu.name : null, args: tu.input ?? null } : { name: null, args: null };
  }
  if (protocol === "openai-response") {
    const arr = Array.isArray(d.output) ? d.output : [];
    const fc = arr.find((b): b is Record<string, unknown> => Boolean(b) && typeof b === "object" && (b as Record<string, unknown>).type === "function_call");
    return fc ? { name: typeof fc.name === "string" ? fc.name : null, args: parseArgs(fc.arguments) } : { name: null, args: null };
  }
  if (protocol === "gemini") {
    const cand = Array.isArray(d.candidates) ? (d.candidates[0] as Record<string, unknown> | undefined) : undefined;
    const content = cand?.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    const hit = parts.find((p): p is Record<string, unknown> => Boolean(p) && typeof p === "object" && Boolean((p as Record<string, unknown>).functionCall));
    const fn = hit?.functionCall as Record<string, unknown> | undefined;
    return fn ? { name: typeof fn.name === "string" ? fn.name : null, args: fn.args ?? null } : { name: null, args: null };
  }
  const ch = Array.isArray(d.choices) ? (d.choices[0] as Record<string, unknown> | undefined) : undefined;
  const msg = ch?.message as Record<string, unknown> | undefined;
  const tc = Array.isArray(msg?.tool_calls) ? (msg.tool_calls[0] as Record<string, unknown> | undefined) : undefined;
  const fn = tc?.function as Record<string, unknown> | undefined;
  return fn ? { name: typeof fn.name === "string" ? fn.name : null, args: parseArgs(fn.arguments) } : { name: null, args: null };
}

export function toolVerdict(name: string | null, args: unknown, ch: ToolChallenge): "pass" | "warn" | "fail" {
  if (name !== ch.name || !args || typeof args !== "object" || Array.isArray(args)) return "fail";
  const rec = args as Record<string, unknown>;
  const rv = rec[ch.regionKey];
  const cv = rec[ch.codeKey];
  if (rv === ch.region && typeof cv === "number" && cv === ch.code) return "pass";
  if ((typeof cv === "string" || typeof cv === "number") && String(rv).toUpperCase() === ch.region && String(cv).trim() === String(ch.code)) {
    return "warn";
  }
  return "fail";
}

function responseShapeOk(protocol: Exclude<VerifyProtocol, "auto">, data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const d = data as Record<string, unknown>;
  if (protocol === "anthropic") return d.type === "message" && d.role === "assistant" && Array.isArray(d.content);
  if (protocol === "openai-response") return d.object === "response" && Array.isArray(d.output);
  if (protocol === "gemini") return Array.isArray(d.candidates) && d.candidates.length > 0;
  return d.object === "chat.completion" && Array.isArray(d.choices);
}

function responseIdOk(protocol: Exclude<VerifyProtocol, "auto">, id: string | null): boolean {
  if (typeof id !== "string" || !id) return false;
  if (protocol === "anthropic") return /^msg_[A-Za-z0-9_-]{8,}/.test(id);
  if (protocol === "openai-response") return /^resp_[A-Za-z0-9_-]{8,}/.test(id);
  if (protocol === "gemini") return /^[A-Za-z0-9_-]{8,}$/.test(id);
  return (
    /^(?:chatcmpl-|cmpl-|msg_|gen-)/.test(id) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  );
}

interface NormalizedUsage {
  promptTokens: number | null;
  uncachedInputTokens: number | null;
  completionTokens: number | null;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}

function extractNormalizedUsage(
  protocol: Exclude<VerifyProtocol, "auto">,
  usageRaw: unknown,
): NormalizedUsage {
  if (!usageRaw || typeof usageRaw !== "object") {
    return {
      promptTokens: null,
      uncachedInputTokens: null,
      completionTokens: null,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    };
  }
  const u = usageRaw as Record<string, unknown>;
  if (protocol === "gemini") {
    const prompt = isNonNegInt(u.promptTokenCount) ? u.promptTokenCount : null;
    const cand = isNonNegInt(u.candidatesTokenCount) ? u.candidatesTokenCount : 0;
    const thoughts = isNonNegInt(u.thoughtsTokenCount) ? u.thoughtsTokenCount : 0;
    const cached = isNonNegInt(u.cachedContentTokenCount) ? u.cachedContentTokenCount : 0;
    const completion = isNonNegInt(u.candidatesTokenCount) || isNonNegInt(u.thoughtsTokenCount) ? cand + thoughts : null;
    return {
      promptTokens: prompt,
      uncachedInputTokens: prompt !== null ? Math.max(0, prompt - cached) : null,
      completionTokens: completion,
      cacheReadTokens: cached,
      cacheCreationTokens: 0,
    };
  }

  const ptd = u.prompt_tokens_details && typeof u.prompt_tokens_details === "object"
    ? (u.prompt_tokens_details as Record<string, unknown>)
    : null;
  const itd = u.input_tokens_details && typeof u.input_tokens_details === "object"
    ? (u.input_tokens_details as Record<string, unknown>)
    : null;

  const cacheRead = Math.max(
    isNonNegInt(u.cache_read_input_tokens) ? u.cache_read_input_tokens : 0,
    isNonNegInt(ptd?.cached_tokens) ? ptd!.cached_tokens : 0,
    isNonNegInt(itd?.cached_tokens) ? itd!.cached_tokens : 0,
    isNonNegInt(u.prompt_cache_hit_tokens) ? u.prompt_cache_hit_tokens : 0,
  );
  const cacheCreate = Math.max(
    isNonNegInt(u.cache_creation_input_tokens) ? u.cache_creation_input_tokens : 0,
    isNonNegInt(ptd?.cache_creation_tokens) ? ptd!.cache_creation_tokens : 0,
  );

  if (protocol === "anthropic") {
    const rawIn = isNonNegInt(u.input_tokens) ? u.input_tokens : null;
    const out = isNonNegInt(u.output_tokens) ? u.output_tokens : null;
    const totalIn = rawIn !== null ? rawIn + cacheRead + cacheCreate : cacheRead + cacheCreate > 0 ? cacheRead + cacheCreate : null;
    return {
      promptTokens: totalIn,
      uncachedInputTokens: rawIn,
      completionTokens: out,
      cacheReadTokens: cacheRead,
      cacheCreationTokens: cacheCreate,
    };
  }

  const rawPrompt = isNonNegInt(u.prompt_tokens)
    ? u.prompt_tokens
    : isNonNegInt(u.input_tokens)
      ? u.input_tokens
      : null;
  const prompt = rawPrompt !== null ? Math.max(rawPrompt, cacheRead) : cacheRead > 0 ? cacheRead : null;
  const completion = isNonNegInt(u.completion_tokens)
    ? u.completion_tokens
    : isNonNegInt(u.output_tokens)
      ? u.output_tokens
      : null;

  return {
    promptTokens: prompt,
    uncachedInputTokens: prompt !== null ? Math.max(0, prompt - cacheRead) : null,
    completionTokens: completion,
    cacheReadTokens: cacheRead,
    cacheCreationTokens: cacheCreate,
  };
}

function anthropicUsageCheck(u1: unknown, u2: unknown): { ok: boolean; notes: string[] } {
  const notes: string[] = [];
  const r1 = u1 && typeof u1 === "object" ? (u1 as Record<string, unknown>) : null;
  const r2 = u2 && typeof u2 === "object" ? (u2 as Record<string, unknown>) : null;
  const totalIn = (r: Record<string, unknown>) =>
    (isNonNegInt(r.input_tokens) ? r.input_tokens : 0) +
    (isNonNegInt(r.cache_read_input_tokens) ? r.cache_read_input_tokens : 0) +
    (isNonNegInt(r.cache_creation_input_tokens) ? r.cache_creation_input_tokens : 0);

  if (!r1 || !isNonNegInt(r1.input_tokens) || !isNonNegInt(r1.output_tokens)) {
    notes.push("首轮 usage 缺少整数 input_tokens / output_tokens");
  } else {
    if (totalIn(r1) <= 0) notes.push("首轮 input_tokens 为 0");
    if (r1.output_tokens <= 0) notes.push("首轮 output_tokens 为 0");
  }
  for (const r of [r1, r2]) {
    if (!r) continue;
    for (const k of ["cache_read_input_tokens", "cache_creation_input_tokens"] as const) {
      if (r[k] != null && !isNonNegInt(r[k])) notes.push(`${k} 不是非负整数`);
    }
  }
  if (r1 && r2 && isNonNegInt(r1.input_tokens) && isNonNegInt(r2.input_tokens) && totalIn(r2) <= totalIn(r1)) {
    notes.push("二轮输入 token 未随多轮上下文增长");
  }
  return { ok: notes.length === 0, notes };
}

function openaiUsageCheck(
  protocol: Exclude<VerifyProtocol, "auto">,
  u: unknown,
): { ok: boolean; notes: string[] } {
  const notes: string[] = [];
  if (!u || typeof u !== "object") return { ok: false, notes: ["未返回 usage 字段"] };
  const rec = u as Record<string, unknown>;
  if (protocol === "gemini") {
    const cand = rec.candidatesTokenCount ?? 0;
    if (!isNonNegInt(rec.promptTokenCount) || !isNonNegInt(cand)) {
      notes.push("usageMetadata 计数异常");
    } else if (isNonNegInt(rec.totalTokenCount) && rec.totalTokenCount < rec.promptTokenCount + cand) {
      notes.push("totalTokenCount 小于输入与输出之和");
    }
    return { ok: notes.length === 0, notes };
  }
  const inK = protocol === "openai-response" ? "input_tokens" : "prompt_tokens";
  const outK = protocol === "openai-response" ? "output_tokens" : "completion_tokens";
  const det = (protocol === "openai-response" ? rec.output_tokens_details : rec.completion_tokens_details) as
    | Record<string, unknown>
    | undefined;
  const inVal = rec[inK];
  const outVal = rec[outK];
  if (!isNonNegInt(inVal) || !isNonNegInt(outVal)) {
    notes.push(`usage 缺少整数 ${inK} / ${outK}`);
    return { ok: false, notes };
  }
  if (inVal <= 0) notes.push(`${inK} 为 0`);
  if (isNonNegInt(rec.total_tokens) && rec.total_tokens !== inVal + outVal) {
    notes.push("total_tokens 与输入输出之和不一致");
  }
  const rt = det?.reasoning_tokens;
  if (rt != null && (!isNonNegInt(rt) || rt > outVal)) {
    notes.push("reasoning_tokens 超过输出 token 总数");
  }
  return { ok: notes.length === 0, notes };
}

function reasoningSignal(
  protocol: Exclude<VerifyProtocol, "auto">,
  data: unknown,
): {
  reasoningTokens: number | null;
  reasoningItem: boolean;
  reasoningContent: boolean;
  thoughtSignatureLen: number;
  strong: boolean;
} {
  const d = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  let tokens: number | null = null;
  let item = false;
  let content = false;
  let sigLen = 0;

  if (protocol === "gemini") {
    const um = d.usageMetadata as Record<string, unknown> | undefined;
    tokens = isNonNegInt(um?.thoughtsTokenCount) ? um!.thoughtsTokenCount : null;
    const cand = Array.isArray(d.candidates) ? (d.candidates[0] as Record<string, unknown> | undefined) : undefined;
    const cObj = cand?.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(cObj?.parts) ? cObj.parts : [];
    for (const p of parts) {
      if (!p || typeof p !== "object") continue;
      const pr = p as Record<string, unknown>;
      if (pr.thought === true) item = true;
      if (typeof pr.thoughtSignature === "string") sigLen = Math.max(sigLen, pr.thoughtSignature.length);
    }
  } else if (protocol === "openai-response") {
    const u = d.usage as Record<string, unknown> | undefined;
    const det = u?.output_tokens_details as Record<string, unknown> | undefined;
    tokens = isNonNegInt(det?.reasoning_tokens) ? det!.reasoning_tokens : null;
    item = Array.isArray(d.output) && d.output.some((o) => Boolean(o) && typeof o === "object" && (o as Record<string, unknown>).type === "reasoning");
  } else {
    const u = d.usage as Record<string, unknown> | undefined;
    const det = u?.completion_tokens_details as Record<string, unknown> | undefined;
    tokens = isNonNegInt(det?.reasoning_tokens) ? det!.reasoning_tokens : null;
    const ch = Array.isArray(d.choices) ? (d.choices[0] as Record<string, unknown> | undefined) : undefined;
    const msg = ch?.message as Record<string, unknown> | undefined;
    content = Boolean(
      (typeof msg?.reasoning_content === "string" && msg.reasoning_content.trim()) ||
        (typeof msg?.reasoning === "string" && msg.reasoning.trim()),
    );
  }

  const strong = (tokens !== null && tokens > 0) || item || content || sigLen > 0;
  return {
    reasoningTokens: tokens,
    reasoningItem: item,
    reasoningContent: content,
    thoughtSignatureLen: sigLen,
    strong,
  };
}

// ---------------------------------------------------------------------------
// Network Transport with Bounded Reads, Redirect Rejection & AbortController
// ---------------------------------------------------------------------------

async function readBoundedText(resp: Response, byteLimit: number): Promise<string> {
  if (!resp.body || typeof resp.body.getReader !== "function") {
    return (await resp.text()).slice(0, byteLimit);
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < byteLimit) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  const merged = new Uint8Array(Math.min(total, byteLimit));
  let offset = 0;
  for (const c of chunks) {
    const take = Math.min(c.byteLength, merged.length - offset);
    if (take <= 0) break;
    merged.set(c.subarray(0, take), offset);
    offset += take;
  }
  return new TextDecoder("utf-8").decode(merged);
}

interface JsonCallResult {
  ok: boolean;
  status: number;
  elapsedMs: number;
  ttfbMs: number | null;
  data: unknown;
  rawText: string;
  error: string | null;
}

async function fetchBoundedJson(
  opts: {
    method: "GET" | "POST";
    url: string;
    headers: Record<string, string>;
    body?: unknown;
    timeoutMs: number;
    maxBytes?: number;
    secrets: readonly string[];
  },
): Promise<JsonCallResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);

  try {
    const resp = await fetch(opts.url, {
      method: opts.method,
      redirect: "manual",
      headers: {
        Accept: "application/json",
        ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        "User-Agent": "RelayPriceVerify/2.0 (+https://agentied.work/verify/)",
        ...opts.headers,
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal: controller.signal,
    });
    const ttfbMs = Math.max(0, Date.now() - started);

    if (resp.status >= 300 && resp.status < 400) {
      await resp.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: 0,
        elapsedMs: Math.max(0, Date.now() - started),
        ttfbMs,
        data: null,
        rawText: "",
        error: `上游返回重定向 (HTTP ${resp.status})，安全策略已拒绝跟随`,
      };
    }

    const text = redactSecrets(await readBoundedText(resp, opts.maxBytes ?? MAX_UPSTREAM_BYTES), opts.secrets);
    const elapsedMs = Math.max(0, Date.now() - started);
    let data: unknown = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    return {
      ok: resp.ok,
      status: resp.status,
      elapsedMs,
      ttfbMs,
      data,
      rawText: text,
      error: resp.ok ? null : extractErrorSnippet(data, text, resp.status, opts.secrets),
    };
  } catch (err) {
    const elapsedMs = Math.max(0, Date.now() - started);
    const msg =
      err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")
        ? `请求超时（>${Math.round(opts.timeoutMs / 1000)}s）`
        : redactSecrets(err instanceof Error ? err.message : String(err), opts.secrets);
    return {
      ok: false,
      status: 0,
      elapsedMs,
      ttfbMs: null,
      data: null,
      rawText: "",
      error: msg.slice(0, 200),
    };
  } finally {
    clearTimeout(timer);
  }
}

function extractErrorSnippet(
  data: unknown,
  rawText: string,
  status: number,
  secrets: readonly string[],
): string {
  let msg = "";
  if (data && typeof data === "object") {
    const rec = data as Record<string, unknown>;
    const errObj = rec.error && typeof rec.error === "object" ? (rec.error as Record<string, unknown>) : null;
    if (typeof errObj?.message === "string") msg = errObj.message;
    else if (typeof rec.message === "string") msg = rec.message;
    else if (typeof rec.error === "string") msg = rec.error;
  }
  if (!msg) msg = rawText;
  const clean = redactSecrets(msg, secrets).replace(/\s+/g, " ").trim().slice(0, 180);
  return clean ? `HTTP ${status}: ${clean}` : `HTTP ${status}`;
}

interface StreamCallResult {
  ok: boolean;
  status: number;
  elapsedMs: number;
  ttfbMs: number | null;
  tps: number | null;
  isSse: boolean;
  text: string;
  returnedModel: string | null;
  responseId: string | null;
  systemFingerprint: string | null;
  shapeOk: boolean;
  usageRaw: unknown;
  error: string | null;
}

async function fetchStreamedCompletion(opts: {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  protocol: Exclude<VerifyProtocol, "auto">;
  timeoutMs: number;
  secrets: readonly string[];
}): Promise<StreamCallResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);

  try {
    const resp = await fetch(opts.url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
        "User-Agent": "RelayPriceVerify/2.0 (+https://agentied.work/verify/)",
        ...opts.headers,
      },
      body: JSON.stringify(opts.body),
      signal: controller.signal,
    });

    if (resp.status >= 300 && resp.status < 400) {
      await resp.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: 0,
        elapsedMs: Math.max(0, Date.now() - started),
        ttfbMs: null,
        tps: null,
        isSse: false,
        text: "",
        returnedModel: null,
        responseId: null,
        systemFingerprint: null,
        shapeOk: false,
        usageRaw: null,
        error: `上游返回重定向 (HTTP ${resp.status})，安全策略已拒绝跟随`,
      };
    }

    if (!resp.ok) {
      const errText = redactSecrets(await readBoundedText(resp, MAX_UPSTREAM_BYTES), opts.secrets);
      let errData: unknown = null;
      try {
        errData = JSON.parse(errText);
      } catch {
        errData = null;
      }
      return {
        ok: false,
        status: resp.status,
        elapsedMs: Math.max(0, Date.now() - started),
        ttfbMs: null,
        tps: null,
        isSse: false,
        text: "",
        returnedModel: null,
        responseId: null,
        systemFingerprint: null,
        shapeOk: false,
        usageRaw: null,
        error: extractErrorSnippet(errData, errText, resp.status, opts.secrets),
      };
    }

    const contentType = (resp.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("application/json") || !resp.body || typeof resp.body.getReader !== "function") {
      const rawText = redactSecrets(await readBoundedText(resp, MAX_UPSTREAM_BYTES), opts.secrets);
      const elapsedMs = Math.max(0, Date.now() - started);
      let json: unknown = null;
      try {
        json = JSON.parse(rawText);
      } catch {
        json = null;
      }
      const d = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
      const retModelRaw = opts.protocol === "gemini" ? d.modelVersion : d.model;
      const retModel = typeof retModelRaw === "string" && retModelRaw.trim() ? redactSecrets(retModelRaw.trim(), opts.secrets) : null;
      const retIdRaw = opts.protocol === "gemini" ? d.responseId : d.id;
      const retId = typeof retIdRaw === "string" && retIdRaw.trim() ? retIdRaw.trim() : null;
      const sysFp = typeof d.system_fingerprint === "string" ? d.system_fingerprint : null;
      const usageRaw = opts.protocol === "gemini" ? d.usageMetadata : d.usage;
      const text = extractText(opts.protocol, json);
      const normUsage = extractNormalizedUsage(opts.protocol, usageRaw);
      const outTok = normUsage.completionTokens ?? (text ? Math.max(1, Math.ceil(text.length / 3.5)) : 0);
      const tps = outTok > 0 ? Math.round((outTok / (Math.max(elapsedMs, 50) / 1000)) * 10) / 10 : null;
      return {
        ok: true,
        status: resp.status,
        elapsedMs,
        ttfbMs: elapsedMs,
        tps,
        isSse: false,
        text,
        returnedModel: retModel,
        responseId: retId,
        systemFingerprint: sysFp,
        shapeOk: responseShapeOk(opts.protocol, json),
        usageRaw: usageRaw ?? null,
        error: null,
      };
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let lineBuf = "";
    let rawFallback = "";
    let sawSseData = false;
    let ttftMs: number | null = null;
    let returnedModel: string | null = null;
    let responseId: string | null = null;
    let systemFingerprint: string | null = null;
    let sawShapeSignal = false;
    let fullText = "";
    let deltaChunks = 0;
    let usageRaw: Record<string, unknown> = {};
    let anthInTokens: number | null = null;
    let anthOutTokens: number | null = null;

    const processLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) return;
      sawSseData = true;
      const payloadStr = line.slice(5).trim();
      if (!payloadStr || payloadStr === "[DONE]") return;

      let ev: unknown;
      try {
        ev = JSON.parse(payloadStr);
      } catch {
        return;
      }
      if (!ev || typeof ev !== "object" || Array.isArray(ev)) return;
      const obj = ev as Record<string, unknown>;

      if (opts.protocol === "anthropic") {
        const et = obj.type;
        if (et === "message_start" && obj.message && typeof obj.message === "object") {
          const msg = obj.message as Record<string, unknown>;
          sawShapeSignal = true;
          if (!returnedModel && typeof msg.model === "string") returnedModel = msg.model.trim();
          if (!responseId && typeof msg.id === "string") responseId = msg.id.trim();
          if (msg.usage && typeof msg.usage === "object") {
            const u = msg.usage as Record<string, unknown>;
            if (isNonNegInt(u.input_tokens)) anthInTokens = u.input_tokens;
            usageRaw = { ...usageRaw, ...u };
          }
        } else if (et === "content_block_delta" && obj.delta && typeof obj.delta === "object") {
          sawShapeSignal = true;
          const d = obj.delta as Record<string, unknown>;
          const piece = typeof d.text === "string" ? d.text : typeof d.thinking === "string" ? d.thinking : "";
          if (piece) {
            if (ttftMs === null) ttftMs = Math.max(0, Date.now() - started);
            if (typeof d.text === "string") fullText += d.text;
            deltaChunks += 1;
          }
        } else if (et === "message_delta" && obj.usage && typeof obj.usage === "object") {
          const u = obj.usage as Record<string, unknown>;
          if (isNonNegInt(u.output_tokens)) anthOutTokens = u.output_tokens;
          usageRaw = { ...usageRaw, ...u };
        }
        return;
      }

      if (opts.protocol === "openai-response") {
        const respObj = obj.response && typeof obj.response === "object" ? (obj.response as Record<string, unknown>) : null;
        if (respObj) {
          sawShapeSignal = true;
          if (!returnedModel && typeof respObj.model === "string") returnedModel = respObj.model.trim();
          if (!responseId && typeof respObj.id === "string") responseId = respObj.id.trim();
          if (respObj.usage && typeof respObj.usage === "object") {
            usageRaw = respObj.usage as Record<string, unknown>;
          }
          if (!fullText && Array.isArray(respObj.output)) {
            const extracted = extractText("openai-response", respObj);
            if (extracted) fullText = extracted;
          }
        }
        if (obj.type === "response.output_text.delta" && typeof obj.delta === "string" && obj.delta) {
          sawShapeSignal = true;
          if (ttftMs === null) ttftMs = Math.max(0, Date.now() - started);
          fullText += obj.delta;
          deltaChunks += 1;
        } else if (obj.type === "response.output_text.done" && !fullText && typeof obj.text === "string") {
          sawShapeSignal = true;
          if (ttftMs === null) ttftMs = Math.max(0, Date.now() - started);
          fullText = obj.text;
        }
        return;
      }

      if (opts.protocol === "gemini") {
        if (!returnedModel && typeof obj.modelVersion === "string") returnedModel = obj.modelVersion.trim();
        if (!responseId && typeof obj.responseId === "string") responseId = obj.responseId.trim();
        if (obj.usageMetadata && typeof obj.usageMetadata === "object") {
          usageRaw = obj.usageMetadata as Record<string, unknown>;
        }
        if (Array.isArray(obj.candidates) && obj.candidates.length > 0) {
          sawShapeSignal = true;
          const piece = extractText("gemini", obj);
          if (piece) {
            if (ttftMs === null) ttftMs = Math.max(0, Date.now() - started);
            fullText += piece;
            deltaChunks += 1;
          }
        }
        return;
      }

      // OpenAI chat completions SSE
      if (!returnedModel && typeof obj.model === "string" && obj.model.trim()) returnedModel = obj.model.trim();
      if (!responseId && typeof obj.id === "string" && obj.id.trim()) responseId = obj.id.trim();
      if (!systemFingerprint && typeof obj.system_fingerprint === "string") systemFingerprint = obj.system_fingerprint;
      if (obj.usage && typeof obj.usage === "object") usageRaw = obj.usage as Record<string, unknown>;
      if (Array.isArray(obj.choices)) {
        sawShapeSignal = true;
        const first = obj.choices[0] as Record<string, unknown> | undefined;
        const delta = first?.delta as Record<string, unknown> | undefined;
        const msg = first?.message as Record<string, unknown> | undefined;
        const piece =
          typeof delta?.content === "string"
            ? delta.content
            : typeof delta?.reasoning_content === "string"
              ? delta.reasoning_content
              : typeof msg?.content === "string"
                ? msg.content
                : "";
        if (piece) {
          if (ttftMs === null) ttftMs = Math.max(0, Date.now() - started);
          if (typeof delta?.content === "string") fullText += delta.content;
          else if (!delta && typeof msg?.content === "string") fullText += msg.content;
          deltaChunks += 1;
        }
      }
    };

    let finished = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          finished = true;
          break;
        }
        const chunkText = decoder.decode(value, { stream: true });
        if (rawFallback.length < MAX_UPSTREAM_BYTES) {
          rawFallback += chunkText.slice(0, MAX_UPSTREAM_BYTES - rawFallback.length);
        }
        lineBuf += chunkText;
        let nl = lineBuf.indexOf("\n");
        while (nl !== -1) {
          processLine(lineBuf.slice(0, nl));
          lineBuf = lineBuf.slice(nl + 1);
          nl = lineBuf.indexOf("\n");
        }
      }
      const tail = decoder.decode();
      if (tail) {
        lineBuf += tail;
        if (rawFallback.length < MAX_UPSTREAM_BYTES) {
          rawFallback += tail.slice(0, MAX_UPSTREAM_BYTES - rawFallback.length);
        }
      }
      if (lineBuf.trim()) processLine(lineBuf);
    } finally {
      if (!finished) await reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }

    const elapsedMs = Math.max(0, Date.now() - started);

    if (!sawSseData && rawFallback.trim()) {
      const cleanRaw = redactSecrets(rawFallback.trim(), opts.secrets);
      let json: unknown = null;
      try {
        json = JSON.parse(cleanRaw);
      } catch {
        json = null;
      }
      if (json && typeof json === "object" && !Array.isArray(json)) {
        const d = json as Record<string, unknown>;
        const retModelRaw = opts.protocol === "gemini" ? d.modelVersion : d.model;
        const retIdRaw = opts.protocol === "gemini" ? d.responseId : d.id;
        const text = extractText(opts.protocol, json);
        const uRaw = opts.protocol === "gemini" ? d.usageMetadata : d.usage;
        const normU = extractNormalizedUsage(opts.protocol, uRaw);
        const outTok = normU.completionTokens ?? (text ? Math.max(1, Math.ceil(text.length / 3.5)) : 0);
        return {
          ok: true,
          status: resp.status,
          elapsedMs,
          ttfbMs: elapsedMs,
          tps: outTok > 0 ? Math.round((outTok / (Math.max(elapsedMs, 50) / 1000)) * 10) / 10 : null,
          isSse: false,
          text,
          returnedModel: typeof retModelRaw === "string" ? redactSecrets(retModelRaw.trim(), opts.secrets) : null,
          responseId: typeof retIdRaw === "string" ? retIdRaw.trim() : null,
          systemFingerprint: typeof d.system_fingerprint === "string" ? d.system_fingerprint : null,
          shapeOk: responseShapeOk(opts.protocol, json),
          usageRaw: uRaw ?? null,
          error: null,
        };
      }
    }

    if (opts.protocol === "anthropic") {
      if (anthInTokens !== null) usageRaw.input_tokens = anthInTokens;
      if (anthOutTokens !== null) usageRaw.output_tokens = anthOutTokens;
    }

    const normUsage = extractNormalizedUsage(opts.protocol, usageRaw);
    const estOutTokens =
      normUsage.completionTokens && normUsage.completionTokens > 0
        ? normUsage.completionTokens
        : Math.max(deltaChunks, Math.ceil(fullText.trim().length / 3.5));

    const effectiveTtft = ttftMs ?? elapsedMs;
    let tps: number | null = null;
    if (estOutTokens > 0) {
      const decodeMs = elapsedMs - effectiveTtft;
      if (estOutTokens > 1 && decodeMs >= 20) {
        tps = Math.round(((estOutTokens - 1) / (decodeMs / 1000)) * 10) / 10;
      } else {
        tps = Math.round((estOutTokens / (Math.max(elapsedMs, 50) / 1000)) * 10) / 10;
      }
    }

    return {
      ok: true,
      status: resp.status,
      elapsedMs,
      ttfbMs: ttftMs,
      tps,
      isSse: sawSseData,
      text: fullText.trim(),
      returnedModel: returnedModel ? redactSecrets(returnedModel, opts.secrets) : null,
      responseId,
      systemFingerprint,
      shapeOk: sawShapeSignal,
      usageRaw: Object.keys(usageRaw).length > 0 ? usageRaw : null,
      error: null,
    };
  } catch (err) {
    const elapsedMs = Math.max(0, Date.now() - started);
    const msg =
      err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")
        ? `流式请求超时（>${Math.round(opts.timeoutMs / 1000)}s）`
        : redactSecrets(err instanceof Error ? err.message : String(err), opts.secrets);
    return {
      ok: false,
      status: 0,
      elapsedMs,
      ttfbMs: null,
      tps: null,
      isSse: false,
      text: "",
      returnedModel: null,
      responseId: null,
      systemFingerprint: null,
      shapeOk: false,
      usageRaw: null,
      error: msg.slice(0, 200),
    };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Stats & Concurrency Helpers
// ---------------------------------------------------------------------------

export function percentile(values: readonly number[], pct: number): number | null {
  if (!values.length) return null;
  const xs = [...values].sort((a, b) => a - b);
  if (xs.length === 1) return Math.round(xs[0]! * 100) / 100;
  const p = Math.max(0, Math.min(100, pct));
  const rank = (p / 100) * (xs.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return Math.round(xs[lo]! * 100) / 100;
  const val = xs[lo]! + (xs[hi]! - xs[lo]!) * (rank - lo);
  return Math.round(val * 100) / 100;
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return results;
}

function statusScore(status: VerifyCheckReceiptV2["status"]): number | null {
  if (status === "pass") return 100;
  if (status === "warn") return 55;
  if (status === "fail") return 0;
  return null;
}

// ---------------------------------------------------------------------------
// Suite Execution Context & Token Ledger
// ---------------------------------------------------------------------------

interface UsageAccumulator {
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  completionTokens: number;
  totalPromptTokens: number;
  totalTokensBilled: number;
}

interface SuiteRuntimeCtx {
  cleanBase: string;
  apiKey: string;
  model: string;
  canonicalModel: string;
  canonicalGroup: string;
  requestedProtocol: VerifyProtocol;
  protocol: Exclude<VerifyProtocol, "auto">;
  tier: ExecutableVerifyTierId;
  seed: number;
  contextTokens: number;
  secrets: string[];
  usageLedger: UsageAccumulator;
  ttftSamples: number[];
  tpsSamples: number[];
  systemFingerprint: string | null;
  returnedModelSample: string | null;
  responseIdSample: string | null;
}

function recordUsage(ctx: SuiteRuntimeCtx, protocol: Exclude<VerifyProtocol, "auto">, usageRaw: unknown): NormalizedUsage {
  const norm = extractNormalizedUsage(protocol, usageRaw);
  const uncached = norm.uncachedInputTokens ?? 0;
  const cacheRead = norm.cacheReadTokens;
  const cacheCreate = norm.cacheCreationTokens;
  const comp = norm.completionTokens ?? 0;
  const prompt = norm.promptTokens ?? uncached + cacheRead + cacheCreate;

  ctx.usageLedger.uncachedInputTokens += uncached;
  ctx.usageLedger.cacheReadTokens += cacheRead;
  ctx.usageLedger.cacheCreationTokens += cacheCreate;
  ctx.usageLedger.completionTokens += comp;
  ctx.usageLedger.totalPromptTokens += prompt;
  ctx.usageLedger.totalTokensBilled += prompt + comp;
  return norm;
}

// ---------------------------------------------------------------------------
// Individual Check Runners
// ---------------------------------------------------------------------------

async function runRoutingCheck(ctx: SuiteRuntimeCtx): Promise<VerifyCheckReceiptV2> {
  const title = "路由与目录对齐";
  const benchmarkBasis = "OpenAI / Anthropic `/v1/models` Catalog Alignment";
  const attempts: Array<{ url: string; headers: Record<string, string> }> = [];

  if (ctx.protocol === "gemini") {
    attempts.push({ url: `${ctx.cleanBase}/v1beta/models`, headers: authHeaders("gemini", ctx.apiKey) });
    attempts.push({ url: `${ctx.cleanBase}/v1/models`, headers: authHeaders("openai", ctx.apiKey) });
  } else if (ctx.protocol === "anthropic") {
    attempts.push({ url: `${ctx.cleanBase}/v1/models`, headers: authHeaders("anthropic", ctx.apiKey) });
  } else {
    attempts.push({ url: `${ctx.cleanBase}/v1/models`, headers: authHeaders("openai", ctx.apiKey) });
  }

  let last: JsonCallResult | null = null;
  let totalMs = 0;

  for (const att of attempts) {
    const r = await fetchBoundedJson({
      method: "GET",
      url: att.url,
      headers: att.headers,
      timeoutMs: L012_TIMEOUT_MS,
      maxBytes: MAX_MODELS_CATALOG_BYTES,
      secrets: ctx.secrets,
    });
    totalMs += r.elapsedMs;
    last = r;
    if (r.ok || r.status === 401 || r.status === 403) break;
    if (r.status !== 404 && r.status !== 405) break;
  }

  const st = last?.status ?? 0;
  if (!last || !last.ok) {
    if (st === 404 || st === 405 || st === 501) {
      const closedStatus: VerifyCheckReceiptV2["status"] = ctx.tier === "l0" ? "warn" : "skipped";
      return {
        id: "routing",
        title,
        benchmarkBasis,
        tier: "l0",
        status: closedStatus,
        score: statusScore(closedStatus),
        maxScore: 100,
        elapsedMs: totalMs,
        httpStatus: st,
        returnedModel: null,
        detail: `站点未开放 /v1/models 目录接口（HTTP ${st}），不阻断实测链路`,
      };
    }
    if (st === 401 || st === 403 || st === 0) {
      return {
        id: "routing",
        title,
        benchmarkBasis,
        tier: "l0",
        status: "fail",
        score: 0,
        maxScore: 100,
        elapsedMs: totalMs,
        httpStatus: st,
        returnedModel: null,
        detail: last?.error || `模型目录请求失败（HTTP ${st || "网络错误"}）`,
      };
    }
    return {
      id: "routing",
      title,
      benchmarkBasis,
      tier: "l0",
      status: "warn",
      score: 55,
      maxScore: 100,
      elapsedMs: totalMs,
      httpStatus: st,
      returnedModel: null,
      detail: last?.error || `模型目录临时不可用（HTTP ${st}），将继续后续探测`,
    };
  }

  const catalogIds = extractCatalogModelIds(last.data);
  if (catalogIds.length === 0) {
    return {
      id: "routing",
      title,
      benchmarkBasis,
      tier: "l0",
      status: "warn",
      score: 55,
      maxScore: 100,
      elapsedMs: totalMs,
      httpStatus: st,
      returnedModel: null,
      detail: "目录接口返回 HTTP 200，但未解析出任何模型 ID",
    };
  }

  const match = matchModelInCatalog(ctx.model, ctx.canonicalModel, catalogIds);
  const inflated = catalogIds.length > MODELS_INFLATION_THRESHOLD;
  const returnedModel = match.matchedModelId ? redactSecrets(match.matchedModelId, ctx.secrets) : null;

  if (!match.hit) {
    const inflationNote = inflated ? `；目录返回 ${catalogIds.length} 个模型（>${MODELS_INFLATION_THRESHOLD}），存在目录注水风险` : "";
    return {
      id: "routing",
      title,
      benchmarkBasis,
      tier: "l0",
      status: "warn",
      score: 55,
      maxScore: 100,
      elapsedMs: totalMs,
      httpStatus: st,
      returnedModel: null,
      detail: `目录共 ${catalogIds.length} 个模型，未命中 "${ctx.model}"（可能为隐藏路由或别名不一致）${inflationNote}`,
    };
  }

  if (inflated) {
    return {
      id: "routing",
      title,
      benchmarkBasis,
      tier: "l0",
      status: "warn",
      score: 55,
      maxScore: 100,
      elapsedMs: totalMs,
      httpStatus: st,
      returnedModel,
      detail: `命中模型 ${returnedModel}（${match.matchType}），但目录膨胀至 ${catalogIds.length} 项（>${MODELS_INFLATION_THRESHOLD}），疑似列表注水`,
    };
  }

  return {
    id: "routing",
    title,
    benchmarkBasis,
    tier: "l0",
    status: "pass",
    score: 100,
    maxScore: 100,
    elapsedMs: totalMs,
    httpStatus: st,
    returnedModel,
    detail:
      match.matchType === "exact"
        ? `目录精确命中 ${returnedModel}（共 ${catalogIds.length} 个可用模型）`
        : `目录通过规范化别名命中 ${returnedModel}（match=${match.matchType}，共 ${catalogIds.length} 个可用模型）`,
  };
}

async function callFingerprintSample(
  ctx: SuiteRuntimeCtx,
  protocol: Exclude<VerifyProtocol, "auto">,
  prompt: string,
): Promise<StreamCallResult> {
  const headers = authHeaders(protocol, ctx.apiKey);
  if (protocol === "openai") {
    const url = endpointUrl(ctx.cleanBase, protocol, ctx.model, true);
    const body = {
      model: ctx.model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: 512,
      temperature: 0,
      stream: true,
      stream_options: { include_usage: true },
    };
    const res = await fetchStreamedCompletion({
      url,
      headers,
      body,
      protocol,
      timeoutMs: L012_TIMEOUT_MS,
      secrets: ctx.secrets,
    });
    if (!res.ok && res.status === 400 && /stream_options/i.test(res.error || "")) {
      return fetchStreamedCompletion({
        url,
        headers,
        body: {
          model: ctx.model,
          messages: [{ role: "user", content: prompt }],
          max_tokens: 512,
          temperature: 0,
          stream: true,
        },
        protocol,
        timeoutMs: L012_TIMEOUT_MS,
        secrets: ctx.secrets,
      });
    }
    return res;
  }

  if (protocol === "openai-response") {
    return fetchStreamedCompletion({
      url: endpointUrl(ctx.cleanBase, protocol, ctx.model, true),
      headers,
      body: {
        model: ctx.model,
        input: prompt,
        max_output_tokens: 400,
        stream: true,
      },
      protocol,
      timeoutMs: L012_TIMEOUT_MS,
      secrets: ctx.secrets,
    });
  }

  if (protocol === "anthropic") {
    return fetchStreamedCompletion({
      url: endpointUrl(ctx.cleanBase, protocol, ctx.model, true),
      headers,
      body: {
        model: ctx.model,
        max_tokens: 64,
        temperature: 0,
        stream: true,
        messages: [{ role: "user", content: prompt }],
      },
      protocol,
      timeoutMs: L012_TIMEOUT_MS,
      secrets: ctx.secrets,
    });
  }

  // Gemini: try SSE stream endpoint, fall back cleanly to :generateContent if 400/404/405
  const streamRes = await fetchStreamedCompletion({
    url: endpointUrl(ctx.cleanBase, "gemini", ctx.model, true),
    headers,
    body: {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 1024 },
    },
    protocol: "gemini",
    timeoutMs: L012_TIMEOUT_MS,
    secrets: ctx.secrets,
  });
  if (!streamRes.ok && (streamRes.status === 404 || streamRes.status === 405 || streamRes.status === 400)) {
    return fetchStreamedCompletion({
      url: endpointUrl(ctx.cleanBase, "gemini", ctx.model, false),
      headers,
      body: {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 1024 },
      },
      protocol: "gemini",
      timeoutMs: L012_TIMEOUT_MS,
      secrets: ctx.secrets,
    });
  }
  return streamRes;
}

async function runFingerprintCheck(ctx: SuiteRuntimeCtx): Promise<VerifyCheckReceiptV2> {
  const title = "协议指纹与双样本延迟";
  const benchmarkBasis = "Mulberry32 Micro-Math + 2-Sample Streaming TTFT/TPS + Native Echo";

  const ch1 = genFingerprint(deriveSeed(ctx.seed, "fingerprint"));
  const ch2 = genFingerprint(deriveSeed(ctx.seed, "fingerprint:s2"));

  let s1 = await callFingerprintSample(ctx, ctx.protocol, ch1.prompt);
  let fallbackNote = "";

  // Auto-protocol fallback when Gemini/Responses endpoint is unsupported (404/405)
  if (
    ctx.requestedProtocol === "auto" &&
    (ctx.protocol === "gemini" || ctx.protocol === "openai-response") &&
    !s1.ok &&
    (s1.status === 404 || s1.status === 405)
  ) {
    const prevProto = ctx.protocol;
    const retry = await callFingerprintSample(ctx, "openai", ch1.prompt);
    if (retry.ok || retry.status !== 404) {
      ctx.protocol = "openai";
      s1 = retry;
      fallbackNote = `（${prevProto} 返回 HTTP ${s1.status}，已自动回退 openai 协议）`;
    }
  }

  if (!s1.ok) {
    return {
      id: "fingerprint",
      title,
      benchmarkBasis,
      tier: "l1",
      status: "fail",
      score: 0,
      maxScore: 100,
      elapsedMs: s1.elapsedMs,
      httpStatus: s1.status,
      returnedModel: s1.returnedModel,
      ttftMs: s1.ttfbMs,
      tps: null,
      detail: `样本 1 调用失败：${s1.error || `HTTP ${s1.status}`}`,
    };
  }

  recordUsage(ctx, ctx.protocol, s1.usageRaw);
  const s2 = await callFingerprintSample(ctx, ctx.protocol, ch2.prompt);
  if (s2.ok) {
    recordUsage(ctx, ctx.protocol, s2.usageRaw);
  }

  const samples = s2.ok ? [s1, s2] : [s1];
  const ttfts = samples.map((s) => s.ttfbMs).filter((v): v is number => v != null && Number.isFinite(v));
  const tpss = samples.map((s) => s.tps).filter((v): v is number => v != null && Number.isFinite(v));
  ctx.ttftSamples.push(...ttfts);
  ctx.tpsSamples.push(...tpss);

  const retModel = s1.returnedModel || s2.returnedModel || null;
  const retId = s1.responseId || s2.responseId || null;
  ctx.systemFingerprint = s1.systemFingerprint || s2.systemFingerprint || null;
  ctx.returnedModelSample = retModel;
  ctx.responseIdSample = retId;

  const math1Ok = hasInt(s1.text, ch1.answer);
  const math2Ok = s2.ok ? hasInt(s2.text, ch2.answer) : true;
  const mathOk = math1Ok && math2Ok;
  const echoOk = modelEchoMatches(ctx.model, retModel);
  const idOk = responseIdOk(ctx.protocol, retId);
  const shapeOk = s1.shapeOk && (!s2.ok || s2.shapeOk);

  let status: VerifyCheckReceiptV2["status"];
  if (echoOk && mathOk && idOk && shapeOk) {
    status = "pass";
  } else if (mathOk && (echoOk || idOk)) {
    status = "warn";
  } else {
    status = "fail";
  }

  const ttftP50 = percentile(ttfts, 50);
  const tpsMed = percentile(tpss, 50);
  const totalElapsed = s1.elapsedMs + s2.elapsedMs;

  const notes: string[] = [];
  if (!echoOk) notes.push(`回显模型「${retModel || "空"}」与请求「${ctx.model}」不一致`);
  if (!idOk) notes.push(`响应 ID 格式不符合 ${ctx.protocol} 原生特征`);
  if (!shapeOk) notes.push("响应缺少原生协议结构字段");
  if (!math1Ok) notes.push(`样本 1 动态算术未返回 ${ch1.answer}`);
  if (s2.ok && !math2Ok) notes.push(`样本 2 动态算术未返回 ${ch2.answer}`);
  if (!s2.ok) notes.push(`样本 2 失败（${s2.error || `HTTP ${s2.status}`}）`);

  const detail =
    notes.length === 0
      ? `2 次采样全部通过（TTFT P50 ${ttftP50 ?? "—"}ms · 吞吐 ${tpsMed ?? "—"} tok/s · model=${retModel}）${fallbackNote}`
      : `${notes.join("；")}${fallbackNote}`;

  return {
    id: "fingerprint",
    title,
    benchmarkBasis,
    tier: "l1",
    status,
    score: statusScore(status),
    maxScore: 100,
    elapsedMs: totalElapsed,
    httpStatus: s1.status,
    returnedModel: retModel,
    ttftMs: ttftP50,
    tps: tpsMed,
    promptTokens: extractNormalizedUsage(ctx.protocol, s1.usageRaw).promptTokens,
    detail,
  };
}

async function runAnthropicThinkingCheck(ctx: SuiteRuntimeCtx): Promise<VerifyCheckReceiptV2> {
  const title = "Thinking 签名防伪与篡改负测";
  const benchmarkBasis = "Anthropic Extended Thinking Round-Trip + Tampered Signature Negative Check";
  const ch = genThinking(deriveSeed(ctx.seed, "thinking"));
  const url = endpointUrl(ctx.cleanBase, "anthropic", ctx.model);
  const headers = authHeaders("anthropic", ctx.apiKey);
  const thinkCfg = { type: "enabled", budget_tokens: 1024 };

  const r1 = await fetchBoundedJson({
    method: "POST",
    url,
    headers,
    body: {
      model: ctx.model,
      max_tokens: 1400,
      temperature: 1,
      thinking: thinkCfg,
      messages: [{ role: "user", content: ch.q1 }],
    },
    timeoutMs: L012_TIMEOUT_MS,
    secrets: ctx.secrets,
  });

  if (!r1.ok || !r1.data || typeof r1.data !== "object") {
    return {
      id: "thinking",
      title,
      benchmarkBasis,
      tier: "l1",
      status: "fail",
      score: 0,
      maxScore: 100,
      elapsedMs: r1.elapsedMs,
      httpStatus: r1.status,
      returnedModel: null,
      negativeCheckPassed: null,
      detail: `Extended Thinking 首轮调用失败：${r1.error || `HTTP ${r1.status}`}`,
    };
  }

  const d1 = r1.data as Record<string, unknown>;
  const retModel = typeof d1.model === "string" ? redactSecrets(d1.model.trim(), ctx.secrets) : null;
  recordUsage(ctx, "anthropic", d1.usage);

  const blocks = Array.isArray(d1.content) ? d1.content : [];
  const thinkBlk = blocks.find(
    (b): b is Record<string, unknown> => Boolean(b) && typeof b === "object" && (b as Record<string, unknown>).type === "thinking",
  );
  const sig = thinkBlk && typeof thinkBlk.signature === "string" ? thinkBlk.signature : "";

  if (!thinkBlk || sig.length < 40) {
    return {
      id: "thinking",
      title,
      benchmarkBasis,
      tier: "l1",
      status: "fail",
      score: 0,
      maxScore: 100,
      elapsedMs: r1.elapsedMs,
      httpStatus: r1.status,
      returnedModel: retModel,
      negativeCheckPassed: null,
      detail: thinkBlk
        ? `存在 thinking 块但缺少有效签名（长度 ${sig.length} < 40），疑似伪造或转译`
        : "未返回原生 thinking 块（疑似被中转剥离或路由至非 Claude 模型）",
    };
  }

  const tamperedBlocks = blocks.map((b) =>
    b === thinkBlk ? { ...(b as Record<string, unknown>), signature: tamperSignature(sig) } : b,
  );
  const buildTurn2 = (content: unknown[]) => ({
    model: ctx.model,
    max_tokens: 1100,
    temperature: 1,
    thinking: thinkCfg,
    messages: [
      { role: "user", content: ch.q1 },
      { role: "assistant", content },
      { role: "user", content: ch.q2 },
    ],
  });

  const [r2, rt] = await Promise.all([
    fetchBoundedJson({
      method: "POST",
      url,
      headers,
      body: buildTurn2(blocks),
      timeoutMs: L012_TIMEOUT_MS,
      secrets: ctx.secrets,
    }),
    fetchBoundedJson({
      method: "POST",
      url,
      headers,
      body: buildTurn2(tamperedBlocks),
      timeoutMs: L012_TIMEOUT_MS,
      secrets: ctx.secrets,
    }),
  ]);

  const d2 = r2.ok && r2.data && typeof r2.data === "object" ? (r2.data as Record<string, unknown>) : null;
  if (d2) recordUsage(ctx, "anthropic", d2.usage);

  const txt2 = d2 ? extractText("anthropic", d2) : "";
  const roundtripOk = r2.ok && hasInt(txt2, ch.answer2);
  const tamper = classifyTamper(rt.status, rt.data);
  const usageCheck = anthropicUsageCheck(d1.usage, d2?.usage ?? null);

  let status: VerifyCheckReceiptV2["status"];
  if (tamper === "accepted") {
    status = "fail";
  } else if (roundtripOk && tamper === "rejected" && usageCheck.ok) {
    status = "pass";
  } else {
    status = "warn";
  }

  const negativeCheckPassed: boolean | null =
    tamper === "accepted" ? false : tamper === "rejected" ? true : null;

  const notes: string[] = [];
  notes.push(
    roundtripOk
      ? `真签名二轮回传通过（${ch.answer1} → ${ch.answer2}，signature ${sig.length} 字符）`
      : `二轮真签名回传异常（HTTP ${r2.status}，期望 ${ch.answer2}）`,
  );
  if (tamper === "accepted") {
    notes.push("篡改 signature 仍被接受（HTTP 200）：签名未校验，疑似伪造 thinking 或剥离历史块");
  } else if (tamper === "rejected") {
    notes.push(`篡改签名被上游拒绝（HTTP ${rt.status}），通过反伪造负测`);
  } else if (tamper === "rejected_other") {
    notes.push(`篡改签名返回 HTTP ${rt.status}（非明确签名报错）`);
  } else {
    notes.push(`篡改签名负测未定论（HTTP ${rt.status || "超时"}）`);
  }
  if (!usageCheck.ok) notes.push(usageCheck.notes.join("、"));

  return {
    id: "thinking",
    title,
    benchmarkBasis,
    tier: "l1",
    status,
    score: statusScore(status),
    maxScore: 100,
    elapsedMs: r1.elapsedMs + Math.max(r2.elapsedMs, rt.elapsedMs),
    httpStatus: tamper === "accepted" ? rt.status : r2.ok ? r2.status : r1.status,
    returnedModel: retModel,
    negativeCheckPassed,
    detail: notes.join("；"),
  };
}

async function runThinkingCheck(ctx: SuiteRuntimeCtx): Promise<VerifyCheckReceiptV2> {
  if (ctx.protocol === "anthropic") {
    return runAnthropicThinkingCheck(ctx);
  }

  const title = "推理遥测与确定性校验";
  const benchmarkBasis = "Native Reasoning Telemetry + Usage Consistency";
  const ch = genThinking(deriveSeed(ctx.seed, "thinking"));
  const url = endpointUrl(ctx.cleanBase, ctx.protocol, ctx.model);
  const headers = authHeaders(ctx.protocol, ctx.apiKey);

  let payload: Record<string, unknown>;
  if (ctx.protocol === "openai-response") {
    payload = { model: ctx.model, max_output_tokens: 1024, input: ch.q1 };
  } else if (ctx.protocol === "gemini") {
    payload = {
      contents: [{ role: "user", parts: [{ text: ch.q1 }] }],
      generationConfig: { maxOutputTokens: 1024, thinkingConfig: { includeThoughts: true } },
    };
  } else {
    payload = { model: ctx.model, max_tokens: 1024, messages: [{ role: "user", content: ch.q1 }] };
  }

  let r = await fetchBoundedJson({
    method: "POST",
    url,
    headers,
    body: payload,
    timeoutMs: L012_TIMEOUT_MS,
    secrets: ctx.secrets,
  });

  let droppedThinkCfg = false;
  if (!r.ok && r.status === 400 && ctx.protocol === "gemini") {
    droppedThinkCfg = true;
    r = await fetchBoundedJson({
      method: "POST",
      url,
      headers,
      body: { contents: [{ role: "user", parts: [{ text: ch.q1 }] }], generationConfig: { maxOutputTokens: 1024 } },
      timeoutMs: L012_TIMEOUT_MS,
      secrets: ctx.secrets,
    });
  }

  if (!r.ok || !r.data || typeof r.data !== "object") {
    return {
      id: "thinking",
      title,
      benchmarkBasis,
      tier: "l1",
      status: "fail",
      score: 0,
      maxScore: 100,
      elapsedMs: r.elapsedMs,
      httpStatus: r.status,
      returnedModel: null,
      negativeCheckPassed: null,
      detail: `推理探测失败：${r.error || `HTTP ${r.status}`}`,
    };
  }

  const d = r.data as Record<string, unknown>;
  const uRaw = ctx.protocol === "gemini" ? d.usageMetadata : d.usage;
  recordUsage(ctx, ctx.protocol, uRaw);
  const retModelRaw = ctx.protocol === "gemini" ? d.modelVersion : d.model;
  const retModel = typeof retModelRaw === "string" ? redactSecrets(retModelRaw.trim(), ctx.secrets) : null;

  const txt = extractText(ctx.protocol, d);
  const okAns = hasInt(txt, ch.answer1);
  const sig = reasoningSignal(ctx.protocol, d);
  const usageCheck = openaiUsageCheck(ctx.protocol, uRaw);
  const isDedicatedReasoningModel = /^(?:o1|o3|o4)(?:-|$)|reasoner|deepseek-r1|qwq|thinking/i.test(ctx.model);

  let status: VerifyCheckReceiptV2["status"];
  if (!okAns) {
    status = "fail";
  } else if (sig.strong && usageCheck.ok) {
    status = "pass";
  } else if (!isDedicatedReasoningModel && usageCheck.ok) {
    // Non-reasoning models (e.g. gpt-4o, deepseek-chat) pass cleanly without reasoning_tokens
    status = "pass";
  } else {
    status = "warn";
  }

  let summary: string;
  if (!okAns) {
    summary = `动态算术推理失败（期望 ${ch.answer1}，实际: ${txt.slice(0, 40) || "空"}）`;
  } else if (sig.strong) {
    summary = `动态校验通过（${ch.answer1}），含原生推理遥测（reasoning_tokens=${sig.reasoningTokens ?? "—"}）`;
  } else if (isDedicatedReasoningModel) {
    summary = `动态校验通过（${ch.answer1}），但专用推理模型未返回有效推理遥测（疑似降智或剥离）`;
  } else {
    summary = `动态校验与 usage 计数正常（${ch.answer1}；非思考档无 reasoning_tokens 属正常）`;
  }
  if (!usageCheck.ok) summary += `；usage 异常：${usageCheck.notes.join("、")}`;
  if (droppedThinkCfg) summary += "；已降级移除 Gemini thinkingConfig 重试";

  return {
    id: "thinking",
    title,
    benchmarkBasis,
    tier: "l1",
    status,
    score: statusScore(status),
    maxScore: 100,
    elapsedMs: r.elapsedMs,
    httpStatus: r.status,
    returnedModel: retModel,
    negativeCheckPassed: null,
    detail: summary,
  };
}

function buildToolPayload(
  protocol: Exclude<VerifyProtocol, "auto">,
  model: string,
  ch: ToolChallenge,
): Record<string, unknown> {
  const params = {
    type: "object",
    properties: {
      [ch.regionKey]: { type: "string", enum: ch.enumValues },
      [ch.codeKey]: { type: "integer" },
    },
    required: [ch.regionKey, ch.codeKey],
  };

  if (protocol === "anthropic") {
    return {
      model,
      max_tokens: 200,
      tools: [{ name: ch.name, description: ch.description, input_schema: params }],
      tool_choice: { type: "any" },
      messages: [{ role: "user", content: ch.message }],
    };
  }
  if (protocol === "openai-response") {
    return {
      model,
      max_output_tokens: 400,
      tools: [{ type: "function", name: ch.name, description: ch.description, parameters: params }],
      tool_choice: "required",
      input: ch.message,
    };
  }
  if (protocol === "gemini") {
    return {
      contents: [{ role: "user", parts: [{ text: ch.message }] }],
      tools: [
        {
          functionDeclarations: [
            {
              name: ch.name,
              description: ch.description,
              parameters: {
                type: "OBJECT",
                properties: {
                  [ch.regionKey]: { type: "STRING", enum: ch.enumValues },
                  [ch.codeKey]: { type: "INTEGER" },
                },
                required: [ch.regionKey, ch.codeKey],
              },
            },
          ],
        },
      ],
      toolConfig: { functionCallingConfig: { mode: "ANY" } },
      generationConfig: { maxOutputTokens: 1024 },
    };
  }
  return {
    model,
    max_tokens: 400,
    tools: [{ type: "function", function: { name: ch.name, description: ch.description, parameters: params } }],
    tool_choice: "required",
    messages: [{ role: "user", content: ch.message }],
  };
}

async function runToolCheck(ctx: SuiteRuntimeCtx): Promise<VerifyCheckReceiptV2> {
  const title = "Typed Tool 防吞工具";
  const benchmarkBasis = "BFCL-Style Dynamic Typed Function Calling";
  const ch = genTool(deriveSeed(ctx.seed, "tool"));

  const r = await fetchBoundedJson({
    method: "POST",
    url: endpointUrl(ctx.cleanBase, ctx.protocol, ctx.model),
    headers: authHeaders(ctx.protocol, ctx.apiKey),
    body: buildToolPayload(ctx.protocol, ctx.model, ch),
    timeoutMs: L012_TIMEOUT_MS,
    secrets: ctx.secrets,
  });

  if (!r.ok || !r.data || typeof r.data !== "object") {
    return {
      id: "tool",
      title,
      benchmarkBasis,
      tier: "l2",
      status: "fail",
      score: 0,
      maxScore: 100,
      elapsedMs: r.elapsedMs,
      httpStatus: r.status,
      returnedModel: null,
      detail: `工具调用请求失败：${r.error || `HTTP ${r.status}`}`,
    };
  }

  const d = r.data as Record<string, unknown>;
  recordUsage(ctx, ctx.protocol, ctx.protocol === "gemini" ? d.usageMetadata : d.usage);
  const retModelRaw = ctx.protocol === "gemini" ? d.modelVersion : d.model;
  const retModel = typeof retModelRaw === "string" ? redactSecrets(retModelRaw.trim(), ctx.secrets) : null;

  const { name, args } = extractToolCall(ctx.protocol, d);
  const status = toolVerdict(name, args, ch);

  const detail =
    status === "pass"
      ? `动态工具 ${ch.name} 精准触发（${ch.regionKey}="${ch.region}", ${ch.codeKey}=${ch.code}）`
      : status === "warn"
        ? `命中动态工具 ${ch.name}，但参数类型漂移（如整型被转为字符串）`
        : `未按 schema 触发工具调用（期望 ${ch.name}，实际 ${name || "空/纯文本"}，疑似静默吞工具）`;

  return {
    id: "tool",
    title,
    benchmarkBasis,
    tier: "l2",
    status,
    score: statusScore(status),
    maxScore: 100,
    elapsedMs: r.elapsedMs,
    httpStatus: r.status,
    returnedModel: retModel,
    detail,
  };
}

function buildCachePayload(
  protocol: Exclude<VerifyProtocol, "auto">,
  model: string,
  prefix: string,
  q: string,
): Record<string, unknown> {
  if (protocol === "anthropic") {
    return {
      model,
      max_tokens: 24,
      temperature: 0,
      system: [{ type: "text", text: prefix, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: q }],
    };
  }
  if (protocol === "openai-response") {
    return { model, max_output_tokens: 400, instructions: prefix, input: q };
  }
  if (protocol === "gemini") {
    return {
      systemInstruction: { parts: [{ text: prefix }] },
      contents: [{ role: "user", parts: [{ text: q }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 1024 },
    };
  }
  return {
    model,
    max_tokens: 256,
    temperature: 0,
    messages: [
      { role: "system", content: prefix },
      { role: "user", content: q },
    ],
  };
}

async function runCacheCheck(ctx: SuiteRuntimeCtx): Promise<VerifyCheckReceiptV2> {
  const title = "两轮 Prompt Cache 真命中";
  const benchmarkBasis = "2-Turn Dynamic Policy Prefix Prompt Cache Probe (~1,350 tok)";
  const ch = genCache(deriveSeed(ctx.seed, "cache"));
  const url = endpointUrl(ctx.cleanBase, ctx.protocol, ctx.model);
  const headers = authHeaders(ctx.protocol, ctx.apiKey);

  const r1 = await fetchBoundedJson({
    method: "POST",
    url,
    headers,
    body: buildCachePayload(ctx.protocol, ctx.model, ch.prefix, ch.q1),
    timeoutMs: L012_TIMEOUT_MS,
    secrets: ctx.secrets,
  });

  if (!r1.ok || !r1.data || typeof r1.data !== "object") {
    return {
      id: "cache",
      title,
      benchmarkBasis,
      tier: "l2",
      status: "fail",
      score: 0,
      maxScore: 100,
      elapsedMs: r1.elapsedMs,
      httpStatus: r1.status,
      returnedModel: null,
      cacheReadTokens: null,
      cacheCreationTokens: null,
      promptTokens: null,
      detail: `缓存预热第 1 轮失败：${r1.error || `HTTP ${r1.status}`}`,
    };
  }

  const d1 = r1.data as Record<string, unknown>;
  const u1 = recordUsage(ctx, ctx.protocol, ctx.protocol === "gemini" ? d1.usageMetadata : d1.usage);

  const r2 = await fetchBoundedJson({
    method: "POST",
    url,
    headers,
    body: buildCachePayload(ctx.protocol, ctx.model, ch.prefix, ch.q2),
    timeoutMs: L012_TIMEOUT_MS,
    secrets: ctx.secrets,
  });

  if (!r2.ok || !r2.data || typeof r2.data !== "object") {
    return {
      id: "cache",
      title,
      benchmarkBasis,
      tier: "l2",
      status: "fail",
      score: 0,
      maxScore: 100,
      elapsedMs: r1.elapsedMs + r2.elapsedMs,
      httpStatus: r2.status,
      returnedModel: null,
      cacheReadTokens: null,
      cacheCreationTokens: u1.cacheCreationTokens || null,
      promptTokens: u1.promptTokens,
      detail: `缓存复查第 2 轮失败：${r2.error || `HTTP ${r2.status}`}`,
    };
  }

  const d2 = r2.data as Record<string, unknown>;
  const u2 = recordUsage(ctx, ctx.protocol, ctx.protocol === "gemini" ? d2.usageMetadata : d2.usage);
  const retModelRaw = ctx.protocol === "gemini" ? d2.modelVersion : d2.model;
  const retModel = typeof retModelRaw === "string" ? redactSecrets(retModelRaw.trim(), ctx.secrets) : null;

  const ans2 = extractText(ctx.protocol, d2);
  const answerOk = ans2.includes(ch.answer2);
  const hit = u2.cacheReadTokens > 0;
  const status: VerifyCheckReceiptV2["status"] = hit && answerOk ? "pass" : "warn";

  let detail: string;
  if (hit && answerOk) {
    detail = `次轮命中缓存读取 ${u2.cacheReadTokens} tokens（首轮写入 ${u1.cacheCreationTokens}），动态条款 ${ch.answer2} 召回正确`;
  } else if (hit) {
    detail = `次轮命中缓存读取 ${u2.cacheReadTokens} tokens，但条款召回错误（期望 ${ch.answer2}）`;
  } else {
    detail = "次轮未观测到缓存读取字段（cache_read=0，可能上游关闭缓存、多账号混池轮询或未达最小缓存阈值）";
  }

  return {
    id: "cache",
    title,
    benchmarkBasis,
    tier: "l2",
    status,
    score: statusScore(status),
    maxScore: 100,
    elapsedMs: r1.elapsedMs + r2.elapsedMs,
    httpStatus: r2.status,
    returnedModel: retModel,
    cacheReadTokens: u2.cacheReadTokens,
    cacheCreationTokens: u2.cacheCreationTokens || u1.cacheCreationTokens || null,
    promptTokens: u2.promptTokens ?? u1.promptTokens,
    detail,
  };
}

async function runIqCheck(
  ctx: SuiteRuntimeCtx,
  id: "iq_trace" | "iq_logic" | "iq_constraints" | "context_hop",
): Promise<VerifyCheckReceiptV2> {
  const derivedSeed = deriveSeed(ctx.seed, id);
  const tier: ExecutableVerifyTierId = id === "context_hop" ? "l3" : "l2";
  const timeoutMs = id === "context_hop" ? L3_CONTEXT_TIMEOUT_MS : L012_TIMEOUT_MS;

  let title: string;
  let benchmarkBasis: string;
  let maxTokens: number;
  let prompt: string;
  let traceCh: IqTraceChallenge | null = null;
  let logicCh: IqLogicChallenge | null = null;
  let constraintsCh: IqConstraintsChallenge | null = null;
  let hopCh: ContextHopChallenge | null = null;

  if (id === "iq_trace") {
    title = "6 步状态机追踪";
    benchmarkBasis = "Deterministic 6-Step Integer State Machine + XOR Checksum";
    maxTokens = 1500;
    traceCh = genIqTrace(derivedSeed);
    prompt = traceCh.prompt;
  } else if (id === "iq_logic") {
    title = "4×3 唯一解逻辑";
    benchmarkBasis = "4×3 Constraint Deduction with Programmatic Unique-Solution Solver";
    maxTokens = 2000;
    logicCh = genIqLogic(derivedSeed);
    prompt = logicCh.prompt;
  } else if (id === "iq_constraints") {
    title = "IFEval 约束遵循";
    benchmarkBasis = "IFEval-Style 4 Simultaneous Verifiable Constraints";
    maxTokens = 600;
    constraintsCh = genIqConstraints(derivedSeed);
    prompt = constraintsCh.prompt;
  } else {
    title = "RULER 长文多跳";
    benchmarkBasis = "RULER 3-Hop Pointer Chain NIAH (Edge 4k–16k Window)";
    maxTokens = 200;
    hopCh = genContextHop(derivedSeed, ctx.contextTokens);
    prompt = hopCh.prompt;
  }

  const r = await fetchBoundedJson({
    method: "POST",
    url: endpointUrl(ctx.cleanBase, ctx.protocol, ctx.model),
    headers: authHeaders(ctx.protocol, ctx.apiKey),
    body: textPayload(ctx.protocol, ctx.model, prompt, maxTokens),
    timeoutMs,
    secrets: ctx.secrets,
  });

  if (!r.ok || !r.data || typeof r.data !== "object") {
    return {
      id,
      title,
      benchmarkBasis,
      tier,
      status: "fail",
      score: 0,
      maxScore: 100,
      elapsedMs: r.elapsedMs,
      httpStatus: r.status,
      returnedModel: null,
      detail: `请求失败：${r.error || `HTTP ${r.status}`}`,
    };
  }

  const d = r.data as Record<string, unknown>;
  const normU = recordUsage(ctx, ctx.protocol, ctx.protocol === "gemini" ? d.usageMetadata : d.usage);
  const retModelRaw = ctx.protocol === "gemini" ? d.modelVersion : d.model;
  const retModel = typeof retModelRaw === "string" ? redactSecrets(retModelRaw.trim(), ctx.secrets) : null;
  const txt = extractText(ctx.protocol, d);

  if (id === "iq_trace" && traceCh) {
    const g = gradeIqTrace(traceCh, txt);
    const detail =
      g.status === "pass"
        ? `6 步状态机追踪全部正确（checksum=${traceCh.answer.checksum}）`
        : !g.parsed
          ? "未返回可解析的 JSON 终态（疑似弱模型或输出截断）"
          : `状态机追踪 ${g.correct}/4 字段正确（期望 checksum=${traceCh.answer.checksum}）`;
    return {
      id,
      title,
      benchmarkBasis,
      tier,
      status: g.status,
      score: statusScore(g.status),
      maxScore: 100,
      elapsedMs: r.elapsedMs,
      httpStatus: r.status,
      returnedModel: retModel,
      promptTokens: normU.promptTokens,
      detail,
    };
  }

  if (id === "iq_logic" && logicCh) {
    const g = gradeIqLogic(logicCh, txt);
    const detail =
      g.status === "pass"
        ? `逻辑推理 ${g.total}/${g.total} 全部正确（${logicCh.clues.length} 条约束，内置求解器唯一解）`
        : !g.parsed
          ? "未返回可解析的 JSON 解答（疑似弱模型或输出截断）"
          : `逻辑推理仅 ${g.correct}/${g.total} 正确（错项：${g.wrong.slice(0, 4).join(", ")}）`;
    return {
      id,
      title,
      benchmarkBasis,
      tier,
      status: g.status,
      score: statusScore(g.status),
      maxScore: 100,
      elapsedMs: r.elapsedMs,
      httpStatus: r.status,
      returnedModel: retModel,
      promptTokens: normU.promptTokens,
      detail,
    };
  }

  if (id === "iq_constraints" && constraintsCh) {
    const g = gradeIqConstraints(constraintsCh, txt);
    const detail =
      g.status === "pass"
        ? "4 条复合约束全部满足（键名、精确长度、禁用字母、严格单调）"
        : `复合约束满足 ${g.passed}/4，未满足：${g.broken.join("、")}`;
    return {
      id,
      title,
      benchmarkBasis,
      tier: "l2",
      status: g.status,
      score: statusScore(g.status),
      maxScore: 100,
      elapsedMs: r.elapsedMs,
      httpStatus: r.status,
      returnedModel: retModel,
      promptTokens: normU.promptTokens,
      detail,
    };
  }

  const g = gradeContextHop(hopCh!, txt, normU.promptTokens);
  let detail: string;
  if (g.status === "pass") {
    detail = `约 ${hopCh!.estTokens} token 长上下文 3 跳追踪正确（prompt_tokens=${g.promptTokens ?? "未返回"}）`;
  } else if (g.status === "warn") {
    const why = g.tokenFlag === "truncation" ? "疑似静默截断输入" : "疑似 token 虚增计费";
    detail = `答案正确，但 prompt_tokens=${g.promptTokens} 与估算 ${hopCh!.estTokens} 偏差异常（${why}）`;
  } else {
    const base = g.decoyHit
      ? `命中诱饵链 ${g.decoyHit}（疑似丢失中段上下文或静默截断）`
      : "未找到正确的 FINAL_CODE（疑似静默截断长上下文或回退弱模型）";
    detail = g.tokenFlag === "truncation"
      ? `${base}；上游 prompt_tokens=${g.promptTokens} 远小于估算 ${hopCh!.estTokens}`
      : base;
  }

  return {
    id: "context_hop",
    title,
    benchmarkBasis,
    tier: "l3",
    status: g.status,
    score: statusScore(g.status),
    maxScore: 100,
    elapsedMs: r.elapsedMs,
    httpStatus: r.status,
    returnedModel: retModel,
    ttftMs: r.ttfbMs,
    promptTokens: g.promptTokens,
    detail,
  };
}

// ---------------------------------------------------------------------------
// Billing / Balance-Diff Audit (/api/user/self)
// ---------------------------------------------------------------------------

function extractQuotaFromUserSelf(data: unknown): number | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const rec = data as Record<string, unknown>;
  const inner = rec.data && typeof rec.data === "object" && !Array.isArray(rec.data)
    ? (rec.data as Record<string, unknown>)
    : rec;
  const q = inner.quota;
  if (typeof q !== "number" || !Number.isFinite(q)) return null;
  return q;
}

function buildBalanceProbeHeaders(sessionCredential: string): Record<string, string> {
  const cred = sessionCredential.trim();
  if (/^bearer\s+/i.test(cred)) {
    return { Authorization: cred };
  }
  if (/^cookie:\s*/i.test(cred)) {
    return { Cookie: cred.replace(/^cookie:\s*/i, "") };
  }
  if (/^[A-Za-z0-9_.-]+=/.test(cred)) {
    return { Cookie: cred };
  }
  return { Authorization: `Bearer ${cred}` };
}

async function resolveModelReferenceUsdRates(
  canonicalModel: string,
  env: Env,
): Promise<{ inUsd: number; outUsd: number; cacheUsd: number } | null> {
  const usdCny = Number(env.USD_CNY_RATE);
  const fx = Number.isFinite(usdCny) && usdCny > 0 ? usdCny : 6.67;

  // Query D1 models table when a live DB binding is present (safe fallback for mock `{}` DBs in tests)
  if (env.DB && typeof (env.DB as { prepare?: unknown }).prepare === "function") {
    try {
      const row = await env.DB.prepare(
        "SELECT official_in_cny, official_out_cny, official_cache_cny FROM models WHERE canonical = ? OR slug = ? LIMIT 1",
      )
        .bind(canonicalModel, canonicalModel)
        .first<{ official_in_cny: number | null; official_out_cny: number | null; official_cache_cny: number | null }>();
      if (row && typeof row.official_in_cny === "number" && row.official_in_cny > 0) {
        const inUsd = row.official_in_cny / fx;
        const outUsd = typeof row.official_out_cny === "number" && row.official_out_cny > 0 ? row.official_out_cny / fx : inUsd;
        const cacheUsd = typeof row.official_cache_cny === "number" && row.official_cache_cny >= 0 ? row.official_cache_cny / fx : inUsd * 0.1;
        return { inUsd, outUsd, cacheUsd };
      }
    } catch {
      // Ignore D1 absence or query failure in stateless/test runs
    }
  }

  return OFFICIAL_USD_RATES[canonicalModel] ?? null;
}

async function queryUserSelfQuota(
  probeUrl: string,
  sessionCredential: string,
  secrets: readonly string[],
): Promise<{ status: number; quota: number | null; elapsedMs: number; error: string | null }> {
  const r = await fetchBoundedJson({
    method: "GET",
    url: probeUrl,
    headers: buildBalanceProbeHeaders(sessionCredential),
    timeoutMs: L012_TIMEOUT_MS,
    secrets,
  });
  if (!r.ok) {
    return {
      status: r.status,
      quota: null,
      elapsedMs: r.elapsedMs,
      error: r.error || `HTTP ${r.status}`,
    };
  }
  const quota = extractQuotaFromUserSelf(r.data);
  if (quota === null) {
    return {
      status: r.status,
      quota: null,
      elapsedMs: r.elapsedMs,
      error: "响应中缺少数值型 quota 字段",
    };
  }
  return { status: r.status, quota, elapsedMs: r.elapsedMs, error: null };
}

function finalizeBillingAudit(opts: {
  beforeQuota: number | null;
  beforeStatus: number;
  beforeError: string | null;
  beforeMs: number;
  afterQuota: number | null;
  afterStatus: number;
  afterError: string | null;
  afterMs: number;
  declaredFxCny: number | null;
  ledger: UsageAccumulator;
  ratesUsd: { inUsd: number; outUsd: number; cacheUsd: number } | null;
  secrets: readonly string[];
}): { audit: BillingAuditV2; receipt: VerifyCheckReceiptV2 } {
  const title = "余额差分汇率审计";
  const benchmarkBasis = "New API `/api/user/self` Balance-Diff FX & Deviation Audit";
  const totalMs = opts.beforeMs + opts.afterMs;
  const tokensBilled = opts.ledger.totalTokensBilled > 0 ? opts.ledger.totalTokensBilled : null;

  if (opts.beforeQuota === null) {
    const note = redactSecrets(`余额初值查询失败（${opts.beforeError || `HTTP ${opts.beforeStatus}`}）`, opts.secrets);
    return {
      audit: {
        probed: false,
        declaredFxCny: opts.declaredFxCny,
        actualFxCny: null,
        billingDeviationPct: null,
        balanceBefore: null,
        balanceAfter: null,
        tokensBilled,
        note,
      },
      receipt: {
        id: "billing_audit",
        title,
        benchmarkBasis,
        tier: "l2",
        status: "warn",
        score: 55,
        maxScore: 100,
        elapsedMs: totalMs,
        httpStatus: opts.beforeStatus,
        returnedModel: null,
        detail: note,
      },
    };
  }

  if (opts.afterQuota === null) {
    const note = redactSecrets(`余额复查失败（${opts.afterError || `HTTP ${opts.afterStatus}`}）`, opts.secrets);
    return {
      audit: {
        probed: false,
        declaredFxCny: opts.declaredFxCny,
        actualFxCny: null,
        billingDeviationPct: null,
        balanceBefore: opts.beforeQuota,
        balanceAfter: null,
        tokensBilled,
        note,
      },
      receipt: {
        id: "billing_audit",
        title,
        benchmarkBasis,
        tier: "l2",
        status: "warn",
        score: 55,
        maxScore: 100,
        elapsedMs: totalMs,
        httpStatus: opts.afterStatus,
        returnedModel: null,
        detail: note,
      },
    };
  }

  const deductedQuota = opts.beforeQuota - opts.afterQuota;
  if (deductedQuota < 0) {
    const note = `探测期间账户额度增加（${opts.beforeQuota} → ${opts.afterQuota}），可能发生并发充值`;
    return {
      audit: {
        probed: true,
        declaredFxCny: opts.declaredFxCny,
        actualFxCny: null,
        billingDeviationPct: null,
        balanceBefore: opts.beforeQuota,
        balanceAfter: opts.afterQuota,
        tokensBilled,
        note,
      },
      receipt: {
        id: "billing_audit",
        title,
        benchmarkBasis,
        tier: "l2",
        status: "warn",
        score: 55,
        maxScore: 100,
        elapsedMs: totalMs,
        httpStatus: opts.afterStatus,
        returnedModel: null,
        detail: note,
      },
    };
  }

  if (deductedQuota === 0) {
    const note = "调用前后 quota 未扣减（可能为免费体验分组、异步延迟入账或低于最小计费单位）";
    return {
      audit: {
        probed: true,
        declaredFxCny: opts.declaredFxCny,
        actualFxCny: 0,
        billingDeviationPct: null,
        balanceBefore: opts.beforeQuota,
        balanceAfter: opts.afterQuota,
        tokensBilled,
        note,
      },
      receipt: {
        id: "billing_audit",
        title,
        benchmarkBasis,
        tier: "l2",
        status: "warn",
        score: 55,
        maxScore: 100,
        elapsedMs: totalMs,
        httpStatus: opts.afterStatus,
        returnedModel: null,
        detail: note,
      },
    };
  }

  const actualUnits = deductedQuota / QUOTA_PER_UNIT;
  let expectedUsd: number | null = null;
  if (opts.ratesUsd && opts.ledger.totalTokensBilled > 0) {
    const rawUsd =
      (opts.ledger.uncachedInputTokens * opts.ratesUsd.inUsd +
        opts.ledger.cacheReadTokens * opts.ratesUsd.cacheUsd +
        opts.ledger.cacheCreationTokens * opts.ratesUsd.inUsd * 1.25 +
        opts.ledger.completionTokens * opts.ratesUsd.outUsd) /
      1_000_000;
    if (rawUsd > 0) expectedUsd = rawUsd;
  }

  if (expectedUsd === null) {
    const note = `实扣 ${Math.round(deductedQuota)} quota（约 ${actualUnits.toFixed(6)} 额度单位），缺少该模型官方参考单价以反推汇率`;
    return {
      audit: {
        probed: true,
        declaredFxCny: opts.declaredFxCny,
        actualFxCny: null,
        billingDeviationPct: null,
        balanceBefore: opts.beforeQuota,
        balanceAfter: opts.afterQuota,
        tokensBilled,
        note,
      },
      receipt: {
        id: "billing_audit",
        title,
        benchmarkBasis,
        tier: "l2",
        status: "pass",
        score: 100,
        maxScore: 100,
        elapsedMs: totalMs,
        httpStatus: opts.afterStatus,
        returnedModel: null,
        detail: note,
      },
    };
  }

  const baseFx = opts.declaredFxCny ?? 1.0;
  const rawActualFx = (actualUnits / expectedUsd) * baseFx;
  const actualFxCny = Math.round(rawActualFx * 10000) / 10000;
  const billingDeviationPct =
    opts.declaredFxCny !== null && opts.declaredFxCny > 0
      ? Math.round(((rawActualFx - opts.declaredFxCny) / opts.declaredFxCny) * 10000) / 100
      : null;

  const overThreshold = billingDeviationPct !== null && Math.abs(billingDeviationPct) > 0.5;
  const status: VerifyCheckReceiptV2["status"] = overThreshold ? "fail" : "pass";
  const note =
    billingDeviationPct !== null
      ? overThreshold
        ? `实扣 ${Math.round(deductedQuota)} quota，反推汇率 ¥${actualFxCny.toFixed(4)} vs 宣称 ¥${opts.declaredFxCny!.toFixed(2)}（偏差 ${billingDeviationPct > 0 ? "+" : ""}${billingDeviationPct.toFixed(2)}% > 0.5% 阈值）`
        : `实扣 ${Math.round(deductedQuota)} quota，反推汇率 ¥${actualFxCny.toFixed(4)} 与宣称一致（偏差 ${billingDeviationPct > 0 ? "+" : ""}${billingDeviationPct.toFixed(2)}%）`
      : `实扣 ${Math.round(deductedQuota)} quota（${tokensBilled ?? 0} tok），折算等值汇率 ¥${actualFxCny.toFixed(4)}`;

  return {
    audit: {
      probed: true,
      declaredFxCny: opts.declaredFxCny,
      actualFxCny,
      billingDeviationPct,
      balanceBefore: opts.beforeQuota,
      balanceAfter: opts.afterQuota,
      tokensBilled,
      note,
    },
    receipt: {
      id: "billing_audit",
      title,
      benchmarkBasis,
      tier: "l2",
      status,
      score: statusScore(status),
      maxScore: 100,
      elapsedMs: totalMs,
      httpStatus: opts.afterStatus,
      returnedModel: null,
      detail: note,
    },
  };
}

// ---------------------------------------------------------------------------
// Non-Compensatory Verdict FSM & Public Entry Point
// ---------------------------------------------------------------------------

function makeSkippedReceipt(id: VerifySuiteCheckId, reason: string): VerifyCheckReceiptV2 {
  const tierMap: Record<VerifySuiteCheckId, ExecutableVerifyTierId> = {
    routing: "l0",
    fingerprint: "l1",
    thinking: "l1",
    tool: "l2",
    cache: "l2",
    iq_trace: "l2",
    iq_logic: "l2",
    iq_constraints: "l2",
    context_hop: "l3",
    billing_audit: "l2",
  };
  const titleMap: Record<VerifySuiteCheckId, string> = {
    routing: "路由与目录对齐",
    fingerprint: "协议指纹与双样本延迟",
    thinking: "Thinking 签名防伪",
    tool: "Typed Tool 防吞工具",
    cache: "两轮 Prompt Cache 真命中",
    iq_trace: "6 步状态机追踪",
    iq_logic: "4×3 唯一解逻辑",
    iq_constraints: "IFEval 约束遵循",
    context_hop: "RULER 长文多跳",
    billing_audit: "余额差分汇率审计",
  };
  return {
    id,
    title: titleMap[id],
    benchmarkBasis: "Skipped",
    tier: tierMap[id],
    status: "skipped",
    score: null,
    maxScore: 100,
    elapsedMs: 0,
    httpStatus: 0,
    returnedModel: null,
    detail: reason,
  };
}

const AUTH_CHECK_SET = new Set<VerifySuiteCheckId>([
  "routing",
  "fingerprint",
  "thinking",
  "tool",
  "cache",
  "billing_audit",
]);
const IQ_CHECK_SET = new Set<VerifySuiteCheckId>([
  "iq_trace",
  "iq_logic",
  "iq_constraints",
  "context_hop",
]);

function evaluateVerdictFsm(opts: {
  tier: ExecutableVerifyTierId;
  checks: readonly VerifyCheckReceiptV2[];
  billingDeviationPct: number | null;
}): {
  authScore: number;
  iqScore: number;
  overallScore: number;
  finalVerdict: FinalVerifyVerdict;
  nonCompensatoryFailReason: string | null;
} {
  const nonSkippedAuth = opts.checks.filter((c) => AUTH_CHECK_SET.has(c.id) && c.status !== "skipped" && c.score !== null);
  const nonSkippedIq = opts.checks.filter((c) => IQ_CHECK_SET.has(c.id) && c.status !== "skipped" && c.score !== null);
  const allNonSkipped = opts.checks.filter((c) => c.status !== "skipped" && c.score !== null);

  const authScore = nonSkippedAuth.length > 0
    ? Math.round(nonSkippedAuth.reduce((sum, c) => sum + (c.score ?? 0), 0) / nonSkippedAuth.length)
    : 0;
  const iqScore = nonSkippedIq.length > 0
    ? Math.round(nonSkippedIq.reduce((sum, c) => sum + (c.score ?? 0), 0) / nonSkippedIq.length)
    : 0;
  const overallScore = allNonSkipped.length > 0
    ? Math.round(allNonSkipped.reduce((sum, c) => sum + (c.score ?? 0), 0) / allNonSkipped.length)
    : 0;

  const thinkingCheck = opts.checks.find((c) => c.id === "thinking");
  const fingerprintCheck = opts.checks.find((c) => c.id === "fingerprint");
  const routingCheck = opts.checks.find((c) => c.id === "routing");

  if (thinkingCheck?.negativeCheckPassed === false) {
    return {
      authScore,
      iqScore,
      overallScore,
      finalVerdict: "FAIL",
      nonCompensatoryFailReason: "篡改 thinking 签名仍被上游接受：签名未做密码学校验，疑似伪造推理或剥离历史块",
    };
  }

  if (fingerprintCheck?.status === "fail") {
    return {
      authScore,
      iqScore,
      overallScore,
      finalVerdict: "FAIL",
      nonCompensatoryFailReason: "核心指纹探测失败（模型不可用、响应结构异常或动态算术挑战未通过）",
    };
  }

  if (opts.billingDeviationPct !== null && Math.abs(opts.billingDeviationPct) > 0.5) {
    return {
      authScore,
      iqScore,
      overallScore,
      finalVerdict: "FAIL",
      nonCompensatoryFailReason: `计费汇率偏差 ${opts.billingDeviationPct > 0 ? "+" : ""}${opts.billingDeviationPct.toFixed(2)}% 超过 0.5% 非补偿红线`,
    };
  }

  if ((opts.tier === "l2" || opts.tier === "l3") && (authScore < 55 || iqScore < 55)) {
    const reasons: string[] = [];
    if (authScore < 55) reasons.push(`真伪特征分 ${authScore} < 55`);
    if (iqScore < 55) reasons.push(`智商保真分 ${iqScore} < 55`);
    return {
      authScore,
      iqScore,
      overallScore,
      finalVerdict: "FAIL",
      nonCompensatoryFailReason: `非补偿门禁未通过（${reasons.join("，")}）`,
    };
  }

  if (
    routingCheck?.status === "fail" &&
    (routingCheck.httpStatus === 401 || routingCheck.httpStatus === 403 || routingCheck.httpStatus === 0)
  ) {
    return {
      authScore,
      iqScore,
      overallScore,
      finalVerdict: "FAIL",
      nonCompensatoryFailReason: `关键路由探测失败（HTTP ${routingCheck.httpStatus}）`,
    };
  }

  const hasWarnOrFail = allNonSkipped.some((c) => c.status === "warn" || c.status === "fail");
  return {
    authScore,
    iqScore,
    overallScore,
    finalVerdict: hasWarnOrFail ? "PARTIAL" : "PASS",
    nonCompensatoryFailReason: null,
  };
}

export async function runVerifySuite(opts: {
  request: VerifySuiteRequest;
  env: Env;
}): Promise<VerifyReportV2> {
  const { request, env } = opts;

  const apiKey = String(request.apiKey || "").trim();
  if (apiKey.length < 6 || apiKey.length > 256) {
    throw new VerifyEngineError("apiKey 长度必须在 6 到 256 字符之间", 400);
  }
  const model = String(request.model || "").trim();
  if (!model || !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,119}$/.test(model) || model.includes("..")) {
    throw new VerifyEngineError("model 参数格式非法", 400);
  }

  const { url: parsedBaseUrl, cleanBase } = validateAndNormalizeBaseUrl(request.baseUrl);
  const balanceProbeUrl = request.balanceProbeUrl?.trim()
    ? validateAndNormalizeProbeUrl(request.balanceProbeUrl)
    : null;
  const sessionCredential = request.sessionCredential?.trim() || null;
  const secrets = [apiKey, sessionCredential ?? ""];

  const tierSpec = VERIFY_TIER_SPECS.find((t) => t.id === request.tier);
  if (!tierSpec || tierSpec.executionMode !== "worker_sync") {
    throw new VerifyEngineError(`不支持的同步验真层级: ${String(request.tier)}`, 400);
  }

  const tier: ExecutableVerifyTierId = request.tier;
  const requestedProtocol = request.protocol ?? "auto";
  const canonicalModel = normalizeCanonicalModel(model);
  const canonicalGroup = normalizeCanonicalGroup(request.canonicalGroup);
  let stationDomain = (request.stationDomain || parsedBaseUrl.hostname).trim().toLowerCase();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(stationDomain)) {
    try {
      stationDomain = new URL(stationDomain).hostname.toLowerCase();
    } catch {
      stationDomain = stationDomain.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    }
  }
  stationDomain = stationDomain.replace(/^\[|\]$/g, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  if (!stationDomain) {
    stationDomain = parsedBaseUrl.hostname.toLowerCase();
  }
  const contextTokens = clampEdgeContextTokens(request.contextTokens);

  let seed: number;
  if (typeof request.seed === "number" && Number.isInteger(request.seed) && request.seed >= 1) {
    seed = request.seed >>> 0;
  } else {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    seed = arr[0]! || 1;
  }

  const ctx: SuiteRuntimeCtx = {
    cleanBase,
    apiKey,
    model,
    canonicalModel,
    canonicalGroup,
    requestedProtocol,
    protocol: resolveVerifyProtocol(requestedProtocol, model),
    tier,
    seed,
    contextTokens,
    secrets,
    usageLedger: {
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      completionTokens: 0,
      totalPromptTokens: 0,
      totalTokensBilled: 0,
    },
    ttftSamples: [],
    tpsSamples: [],
    systemFingerprint: null,
    returnedModelSample: null,
    responseIdSample: null,
  };

  const shouldProbeBilling =
    (tier === "l2" || tier === "l3") && Boolean(balanceProbeUrl) && Boolean(sessionCredential);

  const receiptsById = new Map<VerifySuiteCheckId, VerifyCheckReceiptV2>();

  // Step 1: L0 routing + optional pre-suite /api/user/self quota snapshot
  const [routingReceipt, preBalance] = await Promise.all([
    runRoutingCheck(ctx),
    shouldProbeBilling
      ? queryUserSelfQuota(balanceProbeUrl!, sessionCredential!, secrets)
      : Promise.resolve(null),
  ]);
  receiptsById.set("routing", routingReceipt);

  // Step 2+: L1 / L2 / L3 model execution checks
  const modelChecks = tierSpec.checks.filter((id) => id !== "routing" && id !== "billing_audit");
  if (modelChecks.length > 0) {
    const fpReceipt = await runFingerprintCheck(ctx);
    receiptsById.set("fingerprint", fpReceipt);

    const remaining = modelChecks.filter((id) => id !== "fingerprint");
    const shouldFailFast = fpReceipt.status === "fail" && FAIL_FAST_HTTP.has(fpReceipt.httpStatus);

    if (shouldFailFast) {
      for (const id of remaining) {
        receiptsById.set(id, makeSkippedReceipt(id, "前置指纹探测失败，已跳过剩余检测以免浪费额度"));
      }
    } else if (remaining.length > 0) {
      const concurrency = tier === "l3" ? L3_CONCURRENCY : L12_CONCURRENCY;
      const done = await mapLimit(remaining, concurrency, async (id) => {
        if (id === "thinking") return runThinkingCheck(ctx);
        if (id === "tool") return runToolCheck(ctx);
        if (id === "cache") return runCacheCheck(ctx);
        return runIqCheck(ctx, id as "iq_trace" | "iq_logic" | "iq_constraints" | "context_hop");
      });
      for (const receipt of done) {
        receiptsById.set(receipt.id, receipt);
      }
    }
  }

  // Step 3: Post-suite balance audit (L2+)
  const declaredFxCny =
    typeof request.declaredFxCny === "number" && Number.isFinite(request.declaredFxCny) && request.declaredFxCny > 0
      ? request.declaredFxCny
      : null;

  let billingAudit: BillingAuditV2 = {
    probed: false,
    declaredFxCny,
    actualFxCny: null,
    billingDeviationPct: null,
    balanceBefore: null,
    balanceAfter: null,
    tokensBilled: null,
    note: "未提供 /api/user/self 余额地址与会话凭证，跳过汇率差分审计",
  };

  if (tierSpec.checks.includes("billing_audit")) {
    if (!shouldProbeBilling) {
      receiptsById.set("billing_audit", makeSkippedReceipt("billing_audit", billingAudit.note));
    } else if (preBalance && preBalance.quota !== null) {
      const [postBalance, ratesUsd] = await Promise.all([
        queryUserSelfQuota(balanceProbeUrl!, sessionCredential!, secrets),
        resolveModelReferenceUsdRates(canonicalModel, env),
      ]);
      const finalized = finalizeBillingAudit({
        beforeQuota: preBalance.quota,
        beforeStatus: preBalance.status,
        beforeError: preBalance.error,
        beforeMs: preBalance.elapsedMs,
        afterQuota: postBalance.quota,
        afterStatus: postBalance.status,
        afterError: postBalance.error,
        afterMs: postBalance.elapsedMs,
        declaredFxCny,
        ledger: ctx.usageLedger,
        ratesUsd,
        secrets,
      });
      billingAudit = finalized.audit;
      receiptsById.set("billing_audit", finalized.receipt);
    } else {
      const finalized = finalizeBillingAudit({
        beforeQuota: null,
        beforeStatus: preBalance?.status ?? 0,
        beforeError: preBalance?.error ?? "probe_failed",
        beforeMs: preBalance?.elapsedMs ?? 0,
        afterQuota: null,
        afterStatus: 0,
        afterError: null,
        afterMs: 0,
        declaredFxCny,
        ledger: ctx.usageLedger,
        ratesUsd: null,
        secrets,
      });
      billingAudit = finalized.audit;
      receiptsById.set("billing_audit", finalized.receipt);
    }
  }

  const orderedChecks = tierSpec.checks
    .map((id) => receiptsById.get(id))
    .filter((c): c is VerifyCheckReceiptV2 => Boolean(c));

  const fsm = evaluateVerdictFsm({
    tier,
    checks: orderedChecks,
    billingDeviationPct: billingAudit.billingDeviationPct,
  });

  const now = new Date();
  const testedAt = now.toISOString();
  const timeBucket = computeHourBucketIso(now, DEFAULT_TTL_HOURS);
  const ttlExpiresAt = new Date(now.getTime() + DEFAULT_TTL_HOURS * 3600 * 1000).toISOString();
  const promptSeed = String(seed);

  const [poolKey, seedCommitment, apiKeyHash, fpHash] = await Promise.all([
    sha256Hex(`${stationDomain}|${canonicalModel}|${canonicalGroup}|${ctx.protocol}|${timeBucket}`),
    sha256Hex(`rp_seed_v2|${promptSeed}|${stationDomain}|${canonicalModel}|${timeBucket}`),
    sha256Hex(apiKey),
    sha256Hex(
      `${ctx.protocol}|${ctx.returnedModelSample ?? canonicalModel}|${ctx.systemFingerprint ?? ""}|${ctx.responseIdSample?.slice(0, 8) ?? ""}`,
    ),
  ]);

  const modelFingerprint = ctx.systemFingerprint
    ? redactSecrets(ctx.systemFingerprint, secrets)
    : `fp_${fpHash.slice(0, 16)}`;

  const reportWithoutSig: Omit<VerifyReportV2, "signature"> = {
    reportId: `vr2_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
    schemaVersion: "2.0",
    stationDomain,
    model,
    canonicalModel,
    canonicalGroup,
    protocol: ctx.protocol,
    tier,
    testMode: "byok",
    authoritativeLevel: "B",
    promptSeed,
    seedCommitment,
    modelFingerprint,
    timeBucket,
    testedAt,
    ttlHours: DEFAULT_TTL_HOURS,
    ttlExpiresAt,
    finalVerdict: fsm.finalVerdict,
    authScore: fsm.authScore,
    iqScore: fsm.iqScore,
    overallScore: fsm.overallScore,
    nonCompensatoryFailReason: fsm.nonCompensatoryFailReason
      ? redactSecrets(fsm.nonCompensatoryFailReason, secrets)
      : null,
    ttftP50Ms: percentile(ctx.ttftSamples, 50),
    ttftP95Ms: percentile(ctx.ttftSamples, 95),
    tpsMedian: percentile(ctx.tpsSamples, 50),
    actualFxCny: billingAudit.actualFxCny,
    billingDeviationPct: billingAudit.billingDeviationPct,
    billingAudit,
    checks: orderedChecks,
    isPublicPool: Boolean(request.publishToCommons),
    poolKey,
    keyHashPrefix: apiKeyHash.slice(0, 8),
    signedBy: "relayprice-platform",
  };

  const signature = await signVerifyReport(reportWithoutSig, env);

  return {
    ...reportWithoutSig,
    signature,
  };
}
