/**
 * Shared model, supply-track, and gateway-group standardization & sanitization helpers.
 * Ensures consumer-facing surfaces show uniform, standardized model & channel names
 * while preserving exact API call IDs and backend token group identifiers for integration.
 */

const EXACT_MODEL_NAMES: Readonly<Record<string, string>> = {
  hy3: "Hunyuan HY3",
  hy4: "Hunyuan HY4",
  hy4flash: "Hunyuan HY4 Flash",
  "hy4-preview": "Hunyuan HY4 Preview",
  viduq3: "Vidu Q3",
  "suno-music": "Suno V6",
  midjourney: "Midjourney V8",
  "z-image": "Z-Image Turbo",
  "flux-2-pro": "Flux.2 Pro",
  "wan2.7-image": "Wan 2.7 Image",
  "wan3.0-video": "Wan 3.0 Video",
  "doubao-seed-2.0": "Doubao Seed 2.0",
  "mimo-v2.6-pro": "MiMo V2.6 Pro",
  "mimo-v2.6-flash": "MiMo V2.6 Flash",
  "longcat-2.0": "LongCat 2.0",
  "space-bunny": "Space Bunny",
  "seedream-5.5-uncensored": "Seedream 5.5 (扩展创意)",
};

const TOKEN_DISPLAY_MAP: Readonly<Record<string, string>> = {
  gpt: "GPT",
  glm: "GLM",
  claude: "Claude",
  deepseek: "DeepSeek",
  gemini: "Gemini",
  qwen: "Qwen",
  kimi: "Kimi",
  minimax: "MiniMax",
  grok: "Grok",
  seedream: "Seedream",
  seedance: "Seedance",
  seed: "Seed",
  step: "Step",
  mimo: "MiMo",
  doubao: "Doubao",
  hunyuan: "Hunyuan",
  nano: "Nano",
  banana: "Banana",
  veo: "Veo",
  sora: "Sora",
  kling: "Kling",
  hailuo: "Hailuo",
  opus: "Opus",
  sonnet: "Sonnet",
  haiku: "Haiku",
  fable: "Fable",
  astra: "Astra",
  sol: "Sol",
  terra: "Terra",
  luna: "Luna",
  carbon: "Carbon",
  argon: "Argon",
  hydrogen: "Hydrogen",
  flare: "Flare",
  sunburst: "Sunburst",
  pro: "Pro",
  max: "Max",
  flash: "Flash",
  flashx: "FlashX",
  turbo: "Turbo",
  mini: "Mini",
  lite: "Lite",
  preview: "Preview",
  exp: "(Exp)",
  free: "(Free)",
  image: "Image",
  video: "Video",
  code: "Code",
  vision: "Vision",
  imagine: "Imagine",
  uncensored: "Pro",
  "27b": "27B",
};

const HYPHEN_VERSION_BRANDS = new Set(["gpt", "glm", "step"]);

/**
 * Normalizes a model slug (or fallback display name) into a consistent Title-Cased product name.
 */
export function standardizeModelName(slugOrId: string, rawDisplayName?: string | null): string {
  const source = (slugOrId || rawDisplayName || "").trim();
  if (!source) return "未命名模型";
  const low = source.toLowerCase();
  if (EXACT_MODEL_NAMES[low]) return EXACT_MODEL_NAMES[low];

  // Join hyphenated minor version numbers like `claude-opus-5-5` -> `claude-opus-5.5`
  // while keeping trailing date stamps like `20251001` and single-letter prefixes like `v4.1` / `m3.1` intact.
  let normalized = low
    .replace(/([a-z]{2,})(\d+(?:\.\d+)?)/g, "$1-$2")
    .replace(/(^|-)(\d+)-(\d{1,2})(?=-|$)/g, "$1$2.$3");

  const tokens = normalized.split(/[\s_/]+/).flatMap((part) => part.split("-")).filter(Boolean);
  if (!tokens.length) return rawDisplayName?.trim() || source;

  const out: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (/^\d{8}$/.test(tok)) {
      out.push(`(${tok.slice(0, 4)}-${tok.slice(4, 6)}-${tok.slice(6, 8)})`);
      continue;
    }
    if (
      i === 1 &&
      /^\d/.test(tok) &&
      HYPHEN_VERSION_BRANDS.has(tokens[0]!) &&
      out.length === 1
    ) {
      out[0] = `${out[0]}-${tok}`;
      continue;
    }
    const mapped = TOKEN_DISPLAY_MAP[tok];
    if (mapped) {
      out.push(mapped);
    } else if (/^\d+(\.\d+)?$/.test(tok)) {
      out.push(tok);
    } else if (/^v\d/.test(tok) || /^k\d/.test(tok) || /^m\d/.test(tok) || /^h\d/.test(tok)) {
      out.push(tok.toUpperCase());
    } else {
      out.push(tok.charAt(0).toUpperCase() + tok.slice(1));
    }
  }
  return out.join(" ");
}

export interface ModelBrandInfo {
  family: string;
  badge: string;
  tone: "orange" | "emerald" | "violet" | "blue";
}

/**
 * Resolves a model's canonical brand family, 2-char avatar monogram, and color tone.
 */
export function resolveModelBrand(slugOrId: string, rawFamily?: string | null): ModelBrandInfo {
  const hay = `${rawFamily || ""} ${slugOrId || ""}`.trim().toLowerCase();
  if (hay.includes("claude")) return { family: "Claude", badge: "CL", tone: "orange" };
  if (hay.includes("gpt") || hay.includes("sora")) return { family: "GPT", badge: "GP", tone: "emerald" };
  if (hay.includes("gemini") || hay.includes("nano-banana") || hay.includes("veo")) {
    return { family: "Gemini", badge: "GM", tone: "violet" };
  }
  if (hay.includes("deepseek")) return { family: "DeepSeek", badge: "DS", tone: "blue" };
  if (hay.includes("qwen") || hay.includes("wan")) return { family: "Qwen", badge: "QW", tone: "violet" };
  if (hay.includes("glm")) return { family: "GLM", badge: "GL", tone: "blue" };
  if (hay.includes("kimi")) return { family: "Kimi", badge: "KM", tone: "blue" };
  if (hay.includes("minimax")) return { family: "MiniMax", badge: "MM", tone: "blue" };
  if (/(^|[\s_-])(hy\d|hunyuan)/.test(hay)) return { family: "Hunyuan", badge: "HY", tone: "blue" };
  if (hay.includes("seed") || hay.includes("doubao")) return { family: "Seed", badge: "SD", tone: "blue" };
  if (hay.includes("mimo")) return { family: "MiMo", badge: "MI", tone: "blue" };
  if (hay.includes("step")) return { family: "Step", badge: "ST", tone: "blue" };
  if (hay.includes("grok")) return { family: "Grok", badge: "GK", tone: "blue" };

  const clean = standardizeModelName(slugOrId, rawFamily).replace(/[^a-zA-Z0-9]/g, "");
  return {
    family: "Other",
    badge: (clean.slice(0, 2) || "AI").toUpperCase(),
    tone: "blue",
  };
}

/**
 * Produces a clean public-safe title for a single-model sourcing track without internal procurement jargon.
 */
export function sanitizeSupplyTrackTitle(modelSlug: string, _rawTitle?: string | null): string {
  return standardizeModelName(modelSlug, _rawTitle);
}

export interface StandardizedGatewayGroup {
  rawName: string;
  label: string;
  summary: string;
  caveats: string[];
  sortWeight: number;
}

const GROUP_PRESETS: Readonly<Record<string, Omit<StandardizedGatewayGroup, "rawName">>> = {
  "claude max 满血版": {
    label: "Claude 旗舰专线",
    summary: "Anthropic 旗舰编程专线 · 统一额度按量透明计费",
    caveats: [],
    sortWeight: 0,
  },
  "claude kiro 特惠": {
    label: "Claude 轻量特惠线",
    summary: "Anthropic 轻量特惠通道 · 限流策略以模型说明为准",
    caveats: ["轻量特惠通道", "限时配额"],
    sortWeight: 7,
  },
  "gpt pro 0.15倍率": {
    label: "GPT 旗舰专线",
    summary: "OpenAI 文本旗舰专线 · 统一额度按量计费",
    caveats: [],
    sortWeight: 1,
  },
  "ds 0.10倍率": {
    label: "DeepSeek 满血专线",
    summary: "DeepSeek 满血推理专线 · 稳定低价按量计费",
    caveats: [],
    sortWeight: 2,
  },
  "国模 0.16倍率": {
    label: "国产旗舰聚合线",
    summary: "国产主流推理与编码模型聚合通道",
    caveats: [],
    sortWeight: 3,
  },
  default: {
    label: "标准全能聚合线",
    summary: "多模型标准聚合路由 · 统一额度通用",
    caveats: [],
    sortWeight: 4,
  },
  图片通用: {
    label: "图像通用聚合线",
    summary: "主流图像生成模型聚合通道 · 按张透明计费",
    caveats: [],
    sortWeight: 5,
  },
  图片: {
    label: "图像精选专线",
    summary: "精选画质生图专线 · 按张计费",
    caveats: [],
    sortWeight: 5,
  },
  视频: {
    label: "视频生成专线",
    summary: "主流视频生成模型聚合通道 · 按次计费",
    caveats: [],
    sortWeight: 6,
  },
  福利: {
    label: "每日体验福利线",
    summary: "公益体验文本通道 · 每日限额免费调用",
    caveats: [],
    sortWeight: 9,
  },
  typesafe: {
    label: "结构化决策专线",
    summary: "结构化输出与稳定判定专用通道",
    caveats: [],
    sortWeight: 6,
  },
};

function stripGroupInternalTokens(text: string): string {
  return text
    .replace(/\b0\.\d+\s*倍率\b/gi, "")
    .replace(/参考价\s*[+\-]?\s*\d+%/g, "")
    .replace(/自称\s*Kiro/gi, "轻量特惠")
    .replace(/CCMax/gi, "旗舰号池")
    .replace(/[·•]\s*[·•]+/g, "·")
    .replace(/\s{2,}/g, " ")
    .replace(/^[·\s]+|[·\s]+$/g, "")
    .trim();
}

/**
 * Standardizes and sanitizes backend relay group names, descriptions, and caveats for public UI display.
 */
export function standardizeGatewayGroup(
  rawGroupName: string,
  rawDesc?: string | null,
  rawCaveats?: readonly string[],
): StandardizedGatewayGroup {
  const raw = (rawGroupName || "").trim();
  const key = raw.toLowerCase();
  const preset = GROUP_PRESETS[key];
  if (preset) {
    return { rawName: raw, ...preset };
  }
  const cleanLabel = stripGroupInternalTokens(raw) || "标准通道";
  const cleanDesc = stripGroupInternalTokens(rawDesc || "") || "统一额度通道 · 按模型实时单价计费";
  const cleanCaveats = (rawCaveats ?? []).map(stripGroupInternalTokens).filter(Boolean);
  return {
    rawName: raw,
    label: cleanLabel,
    summary: cleanDesc,
    caveats: cleanCaveats,
    sortWeight: 6,
  };
}
