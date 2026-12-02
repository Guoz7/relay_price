"""Crisp inline stroke SVG icons (Lucide-style, 24×24 grid, currentColor) + the radar brand mark — stdlib only.

Static, server-rendered surfaces use `icon()` (inline <svg aria-hidden="true">). Surfaces whose markup is re-rendered
or whose text is swapped by assets/app.js (setup tabs, copy buttons) use the CSS-mask copies of the same paths in
assets/style.css (`css_mask_url()` generates them), so no icon markup is duplicated in JavaScript.
"""
from __future__ import annotations

from urllib.parse import quote

PATHS: dict[str, str] = {
    "search": '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    "chat": '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
    "file": '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/>',
    "languages": '<path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>',
    "image": '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
    "gift": '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C9.5 3 12 8 12 8s2.5-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
    "code": '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
    "terminal": '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
    "zap": '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
    "book": '<path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/>',
    "compass": '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>',
    "shield": '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
    "users": '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9"/><path d="M16 3.1a4 4 0 0 1 0 7.8"/>',
    "monitor": '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    "phone": '<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/>',
    "globe": '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18"/>',
    "copy": '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    "check": '<path d="M20 6 9 17l-5-5"/>',
    "arrow": '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    "bell": '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
}

# Wizard / hero intent scene id -> icon name
SCENE_ICONS: dict[str, str] = {
    "u-chat": "chat", "u-pdf": "file", "u-translate": "languages", "u-media": "image", "u-free": "gift",
    "claude-code": "terminal", "codex-gpt": "code", "cursor-cherry": "chat", "deepseek": "zap", "gemini-media": "image",
}


def icon(name: str, size: int = 15, cls: str = "ico") -> str:
    body = PATHS.get(name)
    if not body:
        return ""
    return (
        f'<svg class="{cls}" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
        f'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">{body}</svg>'
    )


def brand_mark(size: int = 24) -> str:
    """Self-contained radar brand mark; colours resolve through CSS classes so light / dark themes both stay crisp."""
    return (
        f'<svg class="logo" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">'
        '<rect class="logo-bg" x="1" y="1" width="22" height="22" rx="7"/>'
        '<circle class="logo-fg" cx="12" cy="12" r="6.6" stroke-width="1.3" opacity=".5"/>'
        '<circle class="logo-fg" cx="12" cy="12" r="3.1" stroke-width="1.3" opacity=".8"/>'
        '<path class="logo-fg" d="M12 12 17.4 7.4" stroke-width="1.8" stroke-linecap="round"/>'
        '<circle class="logo-dot" cx="15.4" cy="9.3" r="1.35"/>'
        '</svg>'
    )


def css_mask_url(name: str) -> str:
    """CSS `url("data:image/svg+xml,…")` for mask-image (no commas/semicolons inside, safe for build.minify_css)."""
    svg = (
        "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' "
        "stroke-linecap='round' stroke-linejoin='round'>" + PATHS[name].replace('"', "'") + "</svg>"
    )
    return 'url("data:image/svg+xml,' + quote(svg, safe=" =:/'.-") + '")'
