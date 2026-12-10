"""Corpus-calibrated 15-bit channel-source taxonomy & 11-bit station feature flags.

LOCKED BITMASK CONTRACT — MUST stay bit-for-bit identical to
`v2/packages/shared/src/channels.ts` (bits 0..14 for channels, bits 0..10 for features).

Pure Python stdlib (Linux CI-safe).
"""
from __future__ import annotations

import re
from typing import Any, Iterable

# ============================================================================
# Locked 15-bit channel-source taxonomy (bits 0..14)
# ============================================================================

CHANNEL_TAG_BITS: dict[str, int] = {
    "official_direct": 1 << 0,   # 1     - 自称官转/直连
    "cloud_enterprise": 1 << 1,  # 2     - AWS/Vertex/Azure
    "aistudio": 1 << 2,          # 4     - AI Studio
    "ccmax_pool": 1 << 3,        # 8     - CCMax/Claude号池
    "codex_pool": 1 << 4,        # 16    - Codex/Plus订阅池
    "kiro": 1 << 5,              # 32    - Kiro渠道
    "ide_proxy": 1 << 6,         # 64    - Cursor/Cline/IDE
    "antigravity": 1 << 7,       # 128   - 反重力/Antigravity
    "cli_channel": 1 << 8,       # 256   - CLI渠道
    "official_reverse": 1 << 9,  # 512   - 官逆/网页逆向
    "promo_mix": 1 << 10,        # 1024  - 特惠/混池/限流
    "welfare_free": 1 << 11,     # 2048  - 公益/免费福利
    "high_cache": 1 << 12,       # 4096  - 标明高缓存
    "anti_trunc": 1 << 13,       # 8192  - 抗截断/无注入
    "no_distill": 1 << 14,       # 16384 - 禁止蒸馏
}

CHANNEL_TAG_ORDER: tuple[str, ...] = tuple(CHANNEL_TAG_BITS.keys())

CHANNEL_TAG_META: dict[str, dict[str, Any]] = {
    "official_direct": {
        "bit": 0,
        "mask": 1 << 0,
        "label": "自称官转/直连",
        "short_label": "官转",
        "group": "official",
        "tone": "blue",
    },
    "cloud_enterprise": {
        "bit": 1,
        "mask": 1 << 1,
        "label": "AWS/Vertex/Azure",
        "short_label": "云端企业",
        "group": "cloud",
        "tone": "cyan",
    },
    "aistudio": {
        "bit": 2,
        "mask": 1 << 2,
        "label": "AI Studio",
        "short_label": "AIS",
        "group": "cloud",
        "tone": "indigo",
    },
    "ccmax_pool": {
        "bit": 3,
        "mask": 1 << 3,
        "label": "CCMax / Claude号池",
        "short_label": "CCMax",
        "group": "pool",
        "tone": "violet",
    },
    "codex_pool": {
        "bit": 4,
        "mask": 1 << 4,
        "label": "Codex / Plus 订阅池",
        "short_label": "Codex/号池",
        "group": "pool",
        "tone": "purple",
    },
    "kiro": {
        "bit": 5,
        "mask": 1 << 5,
        "label": "Kiro 渠道",
        "short_label": "Kiro",
        "group": "reverse",
        "tone": "orange",
    },
    "ide_proxy": {
        "bit": 6,
        "mask": 1 << 6,
        "label": "Cursor / Cline / IDE",
        "short_label": "IDE反代",
        "group": "reverse",
        "tone": "orange",
    },
    "antigravity": {
        "bit": 7,
        "mask": 1 << 7,
        "label": "反重力 / Antigravity",
        "short_label": "反重力",
        "group": "reverse",
        "tone": "amber",
    },
    "cli_channel": {
        "bit": 8,
        "mask": 1 << 8,
        "label": "CLI 渠道",
        "short_label": "CLI",
        "group": "reverse",
        "tone": "amber",
    },
    "official_reverse": {
        "bit": 9,
        "mask": 1 << 9,
        "label": "官逆 / 网页逆向",
        "short_label": "官逆/反代",
        "group": "reverse",
        "tone": "rose",
    },
    "promo_mix": {
        "bit": 10,
        "mask": 1 << 10,
        "label": "特惠 / 混池 / 限流",
        "short_label": "特惠混池",
        "group": "promo",
        "tone": "amber",
    },
    "welfare_free": {
        "bit": 11,
        "mask": 1 << 11,
        "label": "公益 / 免费福利",
        "short_label": "公益免费",
        "group": "welfare",
        "tone": "emerald",
    },
    "high_cache": {
        "bit": 12,
        "mask": 1 << 12,
        "label": "标明高缓存",
        "short_label": "高缓存",
        "group": "attr",
        "tone": "teal",
    },
    "anti_trunc": {
        "bit": 13,
        "mask": 1 << 13,
        "label": "抗截断 / 无注入",
        "short_label": "抗截断",
        "group": "attr",
        "tone": "sky",
    },
    "no_distill": {
        "bit": 14,
        "mask": 1 << 14,
        "label": "禁止蒸馏",
        "short_label": "禁蒸馏",
        "group": "attr",
        "tone": "slate",
    },
}

# ============================================================================
# Locked 11-bit station feature flags (bits 0..10)
# ============================================================================

FEATURE_FLAGS: dict[str, int] = {
    "github_oauth": 1 << 0,                   # 1
    "linuxdo_oauth": 1 << 1,                  # 2
    "telegram_oauth": 1 << 2,                 # 4
    "wechat_login": 1 << 3,                   # 8
    "checkin_enabled": 1 << 4,                # 16
    "web_playground": 1 << 5,                 # 32
    "enable_drawing": 1 << 6,                 # 64
    "enable_task": 1 << 7,                    # 128
    "purchase_subscription_enabled": 1 << 8,  # 256
    "self_use_mode_enabled": 1 << 9,          # 512
    "hasShot": 1 << 10,                       # 1024
}

FEATURE_FLAG_ORDER: tuple[str, ...] = tuple(FEATURE_FLAGS.keys())

# ============================================================================
# Corpus-calibrated regex matchers (aligned bit-for-bit with TypeScript)
# Note: Use `(?![a-z0-9_])` instead of `\b` after ASCII tokens so Python's
# Unicode `\b` matches JavaScript's ASCII `\b` identically next to CJK text.
# ============================================================================

_STRIP_FOR_OFFICIAL_DIRECT_RE = re.compile(
    r"官方逆向|官逆|正价\s*k(?:iro|rio)|official[\s_-]?reverse",
    re.I,
)
_STRIP_MINIMAX_RE = re.compile(r"mini[\s_-]?max", re.I)

_RE_OFFICIAL_DIRECT = re.compile(
    r"官转|官方直连|官方\s*key|官\s*key|原生直连|官网直连|"
    r"(?<![a-z])official(?![a-z])|正价|企业专属|企业直连|"
    r"(?<![a-z])enterprise(?![a-z])|独享|官号|直连|官方中转|官方编程|国内直连|自部署",
    re.I,
)

_RE_CLOUD_ENTERPRISE = re.compile(
    r"(?<![a-z])(?:aws(?![a-z])|bedrock|vertex|verter|gcp(?![a-z])|azure|"
    r"az(?:(?![a-z0-9_])|渠道|资源|[-_0-9]))|谷歌云|亚马逊云|微软云",
    re.I,
)

_RE_AISTUDIO = re.compile(
    r"ai[\s_-]?studio|(?<![a-z])ais(?:(?![a-z0-9_])|[-_0-9])",
    re.I,
)

_RE_CCMAX_POOL = re.compile(
    r"(?<![a-z])(?:cc[\s_-]?max|cmax|claude[\s_-]?max|claude[\s_-]?code[\s_-]?max|"
    r"cc[\s_-]?pro|anthropic[\s_-]?pool|claude[\s_-]?code[\s_-]?only)(?![a-z])|"
    r"max号?池|cc号?池|cc专属|claude[\s_-]?pro池",
    re.I,
)

_RE_CODEX_POOL = re.compile(
    r"(?<![a-z])codex(?:(?![a-z0-9_])|[-_0-9]|专属|池|渠道)|"
    r"gpt[\s_-]?plus|gpt[\s_-]?pro池|plus池|pro池|team池|"
    r"订阅池|号池|账号池|拼车|家庭组|oauth池|cookie池|特殊供应|"
    r"chatgpt[\s_-]?plus|chatgpt[\s_-]?pro",
    re.I,
)

_RE_KIRO = re.compile(r"kiro|krio", re.I)

_RE_IDE_PROXY = re.compile(
    r"cursor|(?<![a-z])cline(?:(?![a-z0-9_])|[-_])|(?<![a-z])composer(?:(?![a-z0-9_])|[-_])|"
    r"windsurf|augment|copilot|(?<![a-z])trae(?:(?![a-z0-9_])|[-_])|"
    r"(?<![a-z])warp(?:(?![a-z0-9_])|[-_])|qoder|roo[\s_-]?code|ide反代",
    re.I,
)

_RE_ANTIGRAVITY = re.compile(
    r"antigravity|反重力|(?<![a-z])anti(?:(?![a-z0-9_])|和|混合|渠道|反代|[-_])|"
    r"(?<![a-z])ag(?:渠道|反代)",
    re.I,
)

_RE_CLI_CHANNEL = re.compile(
    r"(?:gemini|claude|codex|grok|gpt)[\s_-]?cli|"
    r"(?<![a-z])cli[\s_-]?(?:gemini|claude|codex|grok|gpt|来源|渠道|反代|池)|"
    r"(?<![a-z])cli[-_]\d",
    re.I,
)

_RE_OFFICIAL_REVERSE = re.compile(
    r"官逆|官方逆向|逆向|反代|(?<![a-z])reverse(?![a-z])|"
    r"web逆向|网页版|web[\s_-]?proxy|cookie反代|镜像反代",
    re.I,
)

_RE_PROMO_MIX = re.compile(
    r"特惠|特价|特供|限时|促销|超低价|低价|跑量|混池|活动|秒杀|"
    r"不稳定|很不稳定|无兜底|不补|"
    r"(?<![a-z])promo(?:(?![a-z0-9_])|[-_])|(?<![a-z])cheap(?:(?![a-z0-9_])|[-_])|折价|特卖",
    re.I,
)

_RE_WELFARE_FREE = re.compile(
    r"公益|福利|免费|白嫖|体验|试用|测试|"
    r"(?<![a-z])(?:free|welfare)(?:(?![a-z0-9_])|[-_])",
    re.I,
)

_RE_HIGH_CACHE = re.compile(r"高缓存|原生缓存|缓存折扣|90%\s*缓存|高命中缓存", re.I)

_RE_ANTI_TRUNC = re.compile(r"抗截断|防截断|无注入|不注入")

_RE_NO_DISTILL = re.compile(r"禁止蒸馏|严禁蒸馏|请勿蒸馏|勿蒸馏|反蒸馏")


def extract_channel_mask(text: str | None) -> int:
    """Extract the locked 15-bit channel-source bitmask from group/model text.

    Enforces strict false-positive guards:
    - `MiniMax` never triggers `ccmax_pool`
    - `官逆` / `官方逆向` never trigger `official_direct`
    - `正价kiro` / `正价krio` triggers `kiro`, NOT `official_direct`
    - `可蒸馏` does NOT trigger `no_distill`
    - `有注入` does NOT trigger `anti_trunc`
    """
    if not text or not isinstance(text, str):
        return 0
    trimmed = text.strip()
    if not trimmed:
        return 0

    mask = 0

    clean_for_official = _STRIP_FOR_OFFICIAL_DIRECT_RE.sub(" ", trimmed)
    if _RE_OFFICIAL_DIRECT.search(clean_for_official):
        mask |= CHANNEL_TAG_BITS["official_direct"]

    if _RE_CLOUD_ENTERPRISE.search(trimmed):
        mask |= CHANNEL_TAG_BITS["cloud_enterprise"]

    if _RE_AISTUDIO.search(trimmed):
        mask |= CHANNEL_TAG_BITS["aistudio"]

    clean_for_ccmax = _STRIP_MINIMAX_RE.sub(" ", trimmed)
    if _RE_CCMAX_POOL.search(clean_for_ccmax):
        mask |= CHANNEL_TAG_BITS["ccmax_pool"]

    if _RE_CODEX_POOL.search(trimmed):
        mask |= CHANNEL_TAG_BITS["codex_pool"]

    if _RE_KIRO.search(trimmed):
        mask |= CHANNEL_TAG_BITS["kiro"]

    if _RE_IDE_PROXY.search(trimmed):
        mask |= CHANNEL_TAG_BITS["ide_proxy"]

    if _RE_ANTIGRAVITY.search(trimmed):
        mask |= CHANNEL_TAG_BITS["antigravity"]

    if _RE_CLI_CHANNEL.search(trimmed):
        mask |= CHANNEL_TAG_BITS["cli_channel"]

    if _RE_OFFICIAL_REVERSE.search(trimmed):
        mask |= CHANNEL_TAG_BITS["official_reverse"]

    if _RE_PROMO_MIX.search(trimmed):
        mask |= CHANNEL_TAG_BITS["promo_mix"]

    if _RE_WELFARE_FREE.search(trimmed):
        mask |= CHANNEL_TAG_BITS["welfare_free"]

    if _RE_HIGH_CACHE.search(trimmed):
        mask |= CHANNEL_TAG_BITS["high_cache"]

    if _RE_ANTI_TRUNC.search(trimmed):
        mask |= CHANNEL_TAG_BITS["anti_trunc"]

    if _RE_NO_DISTILL.search(trimmed):
        mask |= CHANNEL_TAG_BITS["no_distill"]

    return mask


def mask_to_tags(mask: int) -> list[str]:
    """Decode a channel bitmask into an ordered list of canonical tag IDs."""
    if not isinstance(mask, int) or isinstance(mask, bool) or mask <= 0:
        return []
    return [tag for tag in CHANNEL_TAG_ORDER if mask & CHANNEL_TAG_BITS[tag]]


def tags_to_mask(tags: Iterable[str]) -> int:
    """Encode an iterable of channel tag IDs into a bitmask (unknown tags ignored)."""
    mask = 0
    for raw in tags:
        clean = str(raw or "").strip().lower()
        bit = CHANNEL_TAG_BITS.get(clean)
        if bit is not None:
            mask |= bit
    return mask


def extract_channel_tags(text: str | None) -> list[str]:
    """Extract ordered canonical channel tag IDs from free text."""
    return mask_to_tags(extract_channel_mask(text))


def compute_feature_flags(
    status: dict[str, Any] | None,
    enrichment: dict[str, Any] | None = None,
    has_shot: bool = False,
) -> int:
    """Compute the locked 11-bit station feature flags bitmask (bits 0..10)."""
    st = status if isinstance(status, dict) else {}
    enr = enrichment if isinstance(enrichment, dict) else {}

    flags = 0
    if st.get("github_oauth"):
        flags |= FEATURE_FLAGS["github_oauth"]
    if st.get("linuxdo_oauth") or st.get("linuxdo_oauth_enabled") or enr.get("linuxdo_oauth_enabled"):
        flags |= FEATURE_FLAGS["linuxdo_oauth"]
    if st.get("telegram_oauth"):
        flags |= FEATURE_FLAGS["telegram_oauth"]
    if st.get("wechat_login"):
        flags |= FEATURE_FLAGS["wechat_login"]
    if st.get("checkin_enabled"):
        flags |= FEATURE_FLAGS["checkin_enabled"]
    if st.get("web_playground"):
        flags |= FEATURE_FLAGS["web_playground"]
    if st.get("enable_drawing"):
        flags |= FEATURE_FLAGS["enable_drawing"]
    if st.get("enable_task"):
        flags |= FEATURE_FLAGS["enable_task"]
    if (
        enr.get("purchase_subscription_enabled")
        or st.get("purchase_subscription_enabled")
        or st.get("subscription_enabled")
    ):
        flags |= FEATURE_FLAGS["purchase_subscription_enabled"]
    if st.get("self_use_mode_enabled"):
        flags |= FEATURE_FLAGS["self_use_mode_enabled"]
    if has_shot:
        flags |= FEATURE_FLAGS["hasShot"]
    return flags


def decode_feature_flags(flags: int) -> list[str]:
    """Decode an 11-bit feature flags bitmask into an ordered list of flag names."""
    if not isinstance(flags, int) or isinstance(flags, bool) or flags <= 0:
        return []
    return [name for name in FEATURE_FLAG_ORDER if flags & FEATURE_FLAGS[name]]
