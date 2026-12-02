"""Community contact (交流群) snippets — single source of truth is config.json `community_qq_group` (stdlib only).

Every helper returns "" when the group number is unset or malformed, so pages degrade gracefully.
"""
from __future__ import annotations

import re
from html import escape as _esc
from typing import Any

import icons as IC

DEFAULT_TAGLINE = "来这交流学习、选站避坑与反馈收录"


def E(s: Any) -> str:
    return _esc("" if s is None else str(s), quote=True)


def qq_group(cfg: dict[str, Any] | None) -> str:
    v = str((cfg or {}).get("community_qq_group") or "").strip()
    return v if re.fullmatch(r"\d{5,12}", v) else ""


def tagline(cfg: dict[str, Any] | None) -> str:
    return str((cfg or {}).get("community_tagline") or "").strip() or DEFAULT_TAGLINE


def copy_btn(qq: str, cls: str = "btn sm qq-copy") -> str:
    return f'<button type="button" class="{cls}" data-copy-text="{E(qq)}" data-done="已复制群号">复制群号</button>'


def foot_line(cfg: dict[str, Any] | None) -> str:
    """Subtle global footer line (Chinese pages)."""
    qq = qq_group(cfg)
    if not qq:
        return ""
    return f'<p class="community-foot">交流学习 QQ 群：<b>{E(qq)}</b> · {E(tagline(cfg))} {copy_btn(qq, "qq-copy link")}</p>'


def card(cfg: dict[str, Any] | None, title: str, text: str) -> str:
    """Compact community CTA card (homepage consumer zone, /start/ bottom)."""
    qq = qq_group(cfg)
    if not qq:
        return ""
    return (
        '<aside class="community-card" aria-label="交流群">'
        f'<span class="cc-ico">{IC.icon("users", 20)}</span>'
        f'<div class="cc-txt"><b>{E(title)}</b><span>{E(text)}</span></div>'
        f'<div class="cc-act"><span class="cc-qq">QQ 群 <code class="cc-num">{E(qq)}</code></span>{copy_btn(qq)}</div>'
        '</aside>'
    )


def inline(cfg: dict[str, Any] | None) -> str:
    """Inline contact channel fragment for /submit/ and /about/ (e.g. 'QQ 交流群 <code>…</code> [复制群号]')."""
    qq = qq_group(cfg)
    if not qq:
        return ""
    return f'QQ 交流群 <code>{E(qq)}</code> {copy_btn(qq)}'
