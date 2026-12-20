export type ChannelTagId =
  | "official_direct"
  | "cloud_enterprise"
  | "aistudio"
  | "ccmax_pool"
  | "codex_pool"
  | "kiro"
  | "ide_proxy"
  | "antigravity"
  | "cli_channel"
  | "official_reverse"
  | "promo_mix"
  | "welfare_free"
  | "high_cache"
  | "anti_trunc"
  | "no_distill";

export type ChannelTagGroup =
  | "official"
  | "cloud"
  | "pool"
  | "reverse"
  | "promo"
  | "welfare"
  | "attr";

export type ChannelTagTone =
  | "blue"
  | "cyan"
  | "indigo"
  | "violet"
  | "purple"
  | "orange"
  | "amber"
  | "rose"
  | "emerald"
  | "teal"
  | "sky"
  | "slate";

export interface ChannelTagMeta {
  id: ChannelTagId;
  bit: number;
  mask: number;
  label: string;
  shortLabel: string;
  group: ChannelTagGroup;
  tone: ChannelTagTone;
}

/**
 * Locked 15-bit channel-source taxonomy bitmask.
 * MUST match Python `tools/channel_tags.py` bit-for-bit (bits 0..14).
 */
export const CHANNEL_TAG_BITS: Record<ChannelTagId, number> = {
  official_direct: 1 << 0, // 1
  cloud_enterprise: 1 << 1, // 2
  aistudio: 1 << 2, // 4
  ccmax_pool: 1 << 3, // 8
  codex_pool: 1 << 4, // 16
  kiro: 1 << 5, // 32
  ide_proxy: 1 << 6, // 64
  antigravity: 1 << 7, // 128
  cli_channel: 1 << 8, // 256
  official_reverse: 1 << 9, // 512
  promo_mix: 1 << 10, // 1024
  welfare_free: 1 << 11, // 2048
  high_cache: 1 << 12, // 4096
  anti_trunc: 1 << 13, // 8192
  no_distill: 1 << 14, // 16384
} as const;

export const CHANNEL_TAG_CATALOG: readonly ChannelTagMeta[] = [
  {
    id: "official_direct",
    bit: 0,
    mask: CHANNEL_TAG_BITS.official_direct,
    label: "自称官转/直连",
    shortLabel: "官转",
    group: "official",
    tone: "blue",
  },
  {
    id: "cloud_enterprise",
    bit: 1,
    mask: CHANNEL_TAG_BITS.cloud_enterprise,
    label: "AWS/Vertex/Azure",
    shortLabel: "云端企业",
    group: "cloud",
    tone: "cyan",
  },
  {
    id: "aistudio",
    bit: 2,
    mask: CHANNEL_TAG_BITS.aistudio,
    label: "AI Studio",
    shortLabel: "AIS",
    group: "cloud",
    tone: "indigo",
  },
  {
    id: "ccmax_pool",
    bit: 3,
    mask: CHANNEL_TAG_BITS.ccmax_pool,
    label: "CCMax / Claude号池",
    shortLabel: "CCMax",
    group: "pool",
    tone: "violet",
  },
  {
    id: "codex_pool",
    bit: 4,
    mask: CHANNEL_TAG_BITS.codex_pool,
    label: "Codex / Plus 订阅池",
    shortLabel: "Codex/号池",
    group: "pool",
    tone: "purple",
  },
  {
    id: "kiro",
    bit: 5,
    mask: CHANNEL_TAG_BITS.kiro,
    label: "Kiro 渠道",
    shortLabel: "Kiro",
    group: "reverse",
    tone: "orange",
  },
  {
    id: "ide_proxy",
    bit: 6,
    mask: CHANNEL_TAG_BITS.ide_proxy,
    label: "Cursor / Cline / IDE",
    shortLabel: "IDE反代",
    group: "reverse",
    tone: "orange",
  },
  {
    id: "antigravity",
    bit: 7,
    mask: CHANNEL_TAG_BITS.antigravity,
    label: "反重力 / Antigravity",
    shortLabel: "反重力",
    group: "reverse",
    tone: "amber",
  },
  {
    id: "cli_channel",
    bit: 8,
    mask: CHANNEL_TAG_BITS.cli_channel,
    label: "CLI 渠道",
    shortLabel: "CLI",
    group: "reverse",
    tone: "amber",
  },
  {
    id: "official_reverse",
    bit: 9,
    mask: CHANNEL_TAG_BITS.official_reverse,
    label: "官逆 / 网页逆向",
    shortLabel: "官逆/反代",
    group: "reverse",
    tone: "rose",
  },
  {
    id: "promo_mix",
    bit: 10,
    mask: CHANNEL_TAG_BITS.promo_mix,
    label: "特惠 / 混池 / 限流",
    shortLabel: "特惠混池",
    group: "promo",
    tone: "amber",
  },
  {
    id: "welfare_free",
    bit: 11,
    mask: CHANNEL_TAG_BITS.welfare_free,
    label: "公益 / 免费福利",
    shortLabel: "公益免费",
    group: "welfare",
    tone: "emerald",
  },
  {
    id: "high_cache",
    bit: 12,
    mask: CHANNEL_TAG_BITS.high_cache,
    label: "标明高缓存",
    shortLabel: "高缓存",
    group: "attr",
    tone: "teal",
  },
  {
    id: "anti_trunc",
    bit: 13,
    mask: CHANNEL_TAG_BITS.anti_trunc,
    label: "抗截断 / 无注入",
    shortLabel: "抗截断",
    group: "attr",
    tone: "sky",
  },
  {
    id: "no_distill",
    bit: 14,
    mask: CHANNEL_TAG_BITS.no_distill,
    label: "禁止蒸馏",
    shortLabel: "禁蒸馏",
    group: "attr",
    tone: "slate",
  },
] as const;

export const CHANNEL_TAG_MAP: Record<ChannelTagId, ChannelTagMeta> = Object.fromEntries(
  CHANNEL_TAG_CATALOG.map((item) => [item.id, item]),
) as Record<ChannelTagId, ChannelTagMeta>;

export const VALID_CHANNEL_TAG_IDS: ReadonlySet<ChannelTagId> = new Set<ChannelTagId>(
  CHANNEL_TAG_CATALOG.map((item) => item.id),
);

/** One-click preset excluding pure reverse / IDE / Kiro / CLI / Antigravity channels. */
export const REVERSE_AND_POOL_EXCLUDE_PRESET: ChannelTagId[] = [
  "kiro",
  "ide_proxy",
  "antigravity",
  "cli_channel",
  "official_reverse",
];

/** Broader preset excluding both reverse channels AND CCMax / Codex subscription pools. */
export const REVERSE_AND_SUB_POOL_EXCLUDE_PRESET: ChannelTagId[] = [
  "kiro",
  "ide_proxy",
  "antigravity",
  "cli_channel",
  "official_reverse",
  "ccmax_pool",
  "codex_pool",
];

/**
 * Locked 11-bit station feature flags bitmask (bits 0..10).
 * MUST match Python `tools/channel_tags.py` bit-for-bit.
 */
export const FEATURE_FLAGS = {
  githubOauth: 1 << 0, // 1
  linuxdoOauth: 1 << 1, // 2
  telegramOauth: 1 << 2, // 4
  wechatLogin: 1 << 3, // 8
  checkinEnabled: 1 << 4, // 16
  webPlayground: 1 << 5, // 32
  drawingEnabled: 1 << 6, // 64
  videoTaskEnabled: 1 << 7, // 128
  subscriptionEnabled: 1 << 8, // 256
  selfUseMode: 1 << 9, // 512
  hasShot: 1 << 10, // 1024
} as const;

export type FeatureFlagKey = keyof typeof FEATURE_FLAGS;

export interface ModelGroupOffer {
  group: string;
  ratio: number | null;
  channelTags: ChannelTagId[];
  desc: string | null;
}

export interface StationStatusPageMeta {
  uptime24h: number | null;
  status: string | null;
  engine: string | null;
  checkedAt: string | null;
}

export interface StationInfraSummary {
  country: string | null;
  cdn: string | null;
  tlsValid: boolean | null;
  tlsDays: number | null;
  h3: boolean | null;
}

export interface StationDossier {
  systemLabel: string | null;
  registrationEnabled: boolean | null;
  emailVerify: boolean | null;
  turnstile: boolean | null;
  oauthProviders: string[]; // e.g. ["GitHub", "LinuxDO", "Telegram", "微信"]
  checkinEnabled: boolean;
  webPlayground: boolean;
  drawingEnabled: boolean;
  videoTaskEnabled: boolean;
  subscriptionEnabled: boolean;
  selfUseMode: boolean;
  hasShot: boolean;
  payMethods: string[];
  minTopupCny: number | null;
  supportGrade: "FULL" | "BASIC" | "DOCS_ONLY" | "NONE" | null;
  supportSummary: string | null;
  contactBadges: string[];
  statusPageUrl: string | null;
  statusPageMeta?: StationStatusPageMeta | null;
  infra?: StationInfraSummary | null;
  noticeExcerpt: string | null;
  lastAnnouncementAt: string | null;
  channelTags: ChannelTagId[];
  groupSummary: ModelGroupOffer[];
}

export function isValidChannelTagId(value: string): value is ChannelTagId {
  return VALID_CHANNEL_TAG_IDS.has(value as ChannelTagId);
}

export function decodeChannelMask(mask: number | null | undefined): ChannelTagId[] {
  if (typeof mask !== "number" || !Number.isFinite(mask) || mask <= 0) {
    return [];
  }
  const intMask = Math.floor(mask);
  const out: ChannelTagId[] = [];
  for (const item of CHANNEL_TAG_CATALOG) {
    if ((intMask & item.mask) !== 0) {
      out.push(item.id);
    }
  }
  return out;
}

export function encodeChannelMask(tags: Iterable<string>): number {
  let mask = 0;
  for (const raw of tags) {
    const clean = String(raw || "").trim().toLowerCase();
    if (isValidChannelTagId(clean)) {
      mask |= CHANNEL_TAG_BITS[clean];
    }
  }
  return mask;
}

export function parseChannelTagCsv(raw: string | null | undefined): ChannelTagId[] {
  if (!raw || typeof raw !== "string") return [];
  const out: ChannelTagId[] = [];
  const seen = new Set<ChannelTagId>();
  for (const part of raw.split(",")) {
    const clean = part.trim().toLowerCase();
    if (isValidChannelTagId(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

// ============================================================================
// Corpus-calibrated channel regex matchers (aligned bit-for-bit with Python)
// ============================================================================

const STRIP_FOR_OFFICIAL_DIRECT_RE =
  /官方逆向|官逆|正价\s*k(?:iro|rio)|official[\s_-]?reverse/gi;

const STRIP_MINIMAX_RE = /mini[\s_-]?max/gi;

const RE_OFFICIAL_DIRECT =
  /官转|官方直连|官方\s*key|官\s*key|原生直连|官网直连|(?<![a-z])official(?![a-z])|正价|企业专属|企业直连|(?<![a-z])enterprise(?![a-z])|独享|官号|直连|官方中转|官方编程|国内直连|自部署/i;

const RE_CLOUD_ENTERPRISE =
  /(?<![a-z])(?:aws(?![a-z])|bedrock|vertex|verter|gcp(?![a-z])|azure|az(?:\b|渠道|资源|[-_0-9]))|谷歌云|亚马逊云|微软云/i;

const RE_AISTUDIO = /ai[\s_-]?studio|(?<![a-z])ais(?:\b|[-_0-9])/i;

const RE_CCMAX_POOL =
  /(?<![a-z])(?:cc[\s_-]?max|cmax|claude[\s_-]?max|claude[\s_-]?code[\s_-]?max|cc[\s_-]?pro|anthropic[\s_-]?pool|claude[\s_-]?code[\s_-]?only)(?![a-z])|max号?池|cc号?池|cc专属|claude[\s_-]?pro池/i;

const RE_CODEX_POOL =
  /(?<![a-z])codex(?:\b|[-_0-9]|专属|池|渠道)|gpt[\s_-]?plus|gpt[\s_-]?pro池|plus池|pro池|team池|订阅池|号池|账号池|拼车|家庭组|oauth池|cookie池|特殊供应|chatgpt[\s_-]?plus|chatgpt[\s_-]?pro/i;

const RE_KIRO = /kiro|krio/i;

const RE_IDE_PROXY =
  /cursor|(?<![a-z])cline(?:\b|[-_])|(?<![a-z])composer(?:\b|[-_])|windsurf|augment|copilot|(?<![a-z])trae(?:\b|[-_])|(?<![a-z])warp(?:\b|[-_])|qoder|roo[\s_-]?code|ide反代/i;

const RE_ANTIGRAVITY =
  /antigravity|反重力|(?<![a-z])anti(?:\b|和|混合|渠道|反代|[-_])|(?<![a-z])ag(?:渠道|反代)/i;

const RE_CLI_CHANNEL =
  /(?:gemini|claude|codex|grok|gpt)[\s_-]?cli|(?<![a-z])cli[\s_-]?(?:gemini|claude|codex|grok|gpt|来源|渠道|反代|池)|(?<![a-z])cli[-_]\d/i;

const RE_OFFICIAL_REVERSE =
  /官逆|官方逆向|逆向|反代|(?<![a-z])reverse(?![a-z])|web逆向|网页版|web[\s_-]?proxy|cookie反代|镜像反代/i;

const RE_PROMO_MIX =
  /特惠|特价|特供|限时|促销|超低价|低价|跑量|混池|活动|秒杀|不稳定|很不稳定|无兜底|不补|(?<![a-z])promo(?:\b|[-_])|(?<![a-z])cheap(?:\b|[-_])|折价|特卖/i;

const RE_WELFARE_FREE =
  /公益|福利|免费|白嫖|体验|试用|测试|(?<![a-z])(?:free|welfare)(?:\b|[-_])/i;

const RE_HIGH_CACHE = /高缓存|原生缓存|缓存折扣|90%\s*缓存|高命中缓存/i;

const RE_ANTI_TRUNC = /抗截断|防截断|无注入|不注入/;

const RE_NO_DISTILL = /禁止蒸馏|严禁蒸馏|请勿蒸馏|勿蒸馏|反蒸馏/;

/**
 * Extracts the 15-bit channel-source bitmask from group names, descriptions, caveats, or model names.
 * Enforces strict false-positive guards:
 * - `MiniMax` never triggers `ccmax_pool`
 * - `官逆` / `官方逆向` never trigger `official_direct`
 * - `正价kiro` triggers `kiro`, NOT `official_direct`
 * - `可蒸馏` does NOT trigger `no_distill`
 * - `有注入` does NOT trigger `anti_trunc`
 */
export function extractChannelMaskFromText(text: string | null | undefined): number {
  if (!text || typeof text !== "string") return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;

  let mask = 0;

  const cleanForOfficial = trimmed.replace(STRIP_FOR_OFFICIAL_DIRECT_RE, " ");
  if (RE_OFFICIAL_DIRECT.test(cleanForOfficial)) {
    mask |= CHANNEL_TAG_BITS.official_direct;
  }

  if (RE_CLOUD_ENTERPRISE.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.cloud_enterprise;
  }

  if (RE_AISTUDIO.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.aistudio;
  }

  const cleanForCcmax = trimmed.replace(STRIP_MINIMAX_RE, " ");
  if (RE_CCMAX_POOL.test(cleanForCcmax)) {
    mask |= CHANNEL_TAG_BITS.ccmax_pool;
  }

  if (RE_CODEX_POOL.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.codex_pool;
  }

  if (RE_KIRO.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.kiro;
  }

  if (RE_IDE_PROXY.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.ide_proxy;
  }

  if (RE_ANTIGRAVITY.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.antigravity;
  }

  if (RE_CLI_CHANNEL.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.cli_channel;
  }

  if (RE_OFFICIAL_REVERSE.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.official_reverse;
  }

  if (RE_PROMO_MIX.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.promo_mix;
  }

  if (RE_WELFARE_FREE.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.welfare_free;
  }

  if (RE_HIGH_CACHE.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.high_cache;
  }

  if (RE_ANTI_TRUNC.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.anti_trunc;
  }

  if (RE_NO_DISTILL.test(trimmed)) {
    mask |= CHANNEL_TAG_BITS.no_distill;
  }

  return mask;
}

export function extractChannelTagsFromText(text: string | null | undefined): ChannelTagId[] {
  return decodeChannelMask(extractChannelMaskFromText(text));
}
