"""No-login station peek panel ("免登录站内透视": redacted WebP shots + announcements + group glance).

Pure Python stdlib (never imports Playwright/PIL). Reads `data/shots/manifest.json` produced by
`tools/capture_shots.py` and optionally copies referenced `.webp` files to `dist/shots/` when
`shots_base_url` is a local path (default `/shots`), or leaves them external when configured to
an R2/CDN origin (e.g. `https://shots.agentied.work`).
"""
from __future__ import annotations

import html as html_mod
import json
import re
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

import consumer as CM
import dashboard as DB

CST = timezone(timedelta(hours=8))

_SAFE_SHOT_FILE_RE = re.compile(r"^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+\.webp$")
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_SECRET_RE = re.compile(
    r"\b(?:sk-[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._-]{12,})\b"
)
_TAG_RE = re.compile(r"<[^>]+>")
_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")
_URL_RE = re.compile(r"https?://\S+", re.I)

# Plain-Chinese softening for third-party station copy so raw announcements / group descriptions
# never trip verify_dist.check_plain_language() on first screen.
_JARGON_SOFTEN: tuple[tuple[str, str], ...] = (
    ("OpenAI Responses", "新版接口"),
    ("Turnstile", "人机校验"),
    ("quota_per_unit", "额度单位"),
    ("billing_expr", "计费公式"),
    ("Stage 1 封顶", "公开校验封顶"),
    ("P10–P90", "常规区间"),
    ("IQR", "波动区间"),
    ("对数轴", "比例轴"),
)

_ANN_TYPES: dict[str, tuple[str, str]] = {
    "warning": ("提醒", "warn"),
    "danger": ("重要", "danger"),
    "error": ("故障", "danger"),
    "success": ("上新", "ok"),
    "ongoing": ("进行中", "info"),
    "info": ("公告", "info"),
}


def E(s: Any) -> str:
    return html_mod.escape("" if s is None else str(s), quote=True)


def sanitize_public_text(raw: Any, limit: int = 200) -> str:
    """Strip HTML, secrets, emails, URLs and raw protocol jargon from third-party station text."""
    s = str(raw or "")
    if not s:
        return ""
    s = html_mod.unescape(s)
    s = _MD_LINK_RE.sub(r"\1", s)
    s = _TAG_RE.sub(" ", s)
    s = _SECRET_RE.sub("[已脱敏]", s)
    s = _EMAIL_RE.sub("[已脱敏]", s)
    s = _URL_RE.sub("", s)
    s = re.sub(r"[#>*`~_]+", " ", s)
    for bad, repl in _JARGON_SOFTEN:
        if bad in s:
            s = s.replace(bad, repl)
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > limit:
        s = s[: limit - 1].rstrip() + "…"
    return s


def _safe_http_url(raw: Any) -> str:
    u = str(raw or "").strip()
    if not u:
        return ""
    try:
        sp = urlsplit(u)
    except ValueError:
        return ""
    if sp.scheme not in ("http", "https") or not sp.netloc:
        return ""
    return u[:300]


def _safe_shot_file(raw: Any) -> str:
    rel = str(raw or "").strip().replace("\\", "/")
    if not rel or ".." in rel or rel.startswith("/"):
        return ""
    return rel if _SAFE_SHOT_FILE_RE.match(rel) else ""


def fmt_captured_cst(iso_str: str | None) -> str:
    """Format an ISO timestamp as Beijing time `YYYY-MM-DD HH:MM`."""
    s = str(iso_str or "").strip()
    if not s:
        return ""
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(CST).strftime("%Y-%m-%d %H:%M")
    except ValueError:
        return s[:16].replace("T", " ")


def load_manifest(data_dir: Path) -> dict[str, Any]:
    """Load `data/shots/manifest.json` gracefully; returns an empty v1 manifest if missing or invalid."""
    p = data_dir / "shots" / "manifest.json"
    if p.is_file():
        try:
            doc = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(doc, dict) and isinstance(doc.get("stations"), dict):
                return doc
        except Exception:  # noqa: BLE001
            pass
    return {"schema_version": 1, "updated_at": "", "stations": {}}


def shots_base_url(cfg: dict[str, Any] | None) -> str:
    """Base URL prefix for WebP shots (`/shots` locally, or `https://shots.agentied.work` on R2)."""
    raw = str((cfg or {}).get("shots_base_url") or "/shots").strip().rstrip("/")
    return raw or "/shots"


def station_entry(manifest: dict[str, Any] | None, dom: str) -> dict[str, Any] | None:
    sts = (manifest or {}).get("stations")
    if not isinstance(sts, dict):
        return None
    ent = sts.get(dom) or sts.get(dom.lower())
    return ent if isinstance(ent, dict) else None


def valid_shots(entry: dict[str, Any] | None) -> list[dict[str, Any]]:
    if not isinstance(entry, dict):
        return []
    raw = entry.get("shots")
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    for sh in raw:
        if not isinstance(sh, dict):
            continue
        rel = _safe_shot_file(sh.get("file"))
        if not rel:
            continue
        out.append({**sh, "file": rel})
    return out


def has_shots(manifest: dict[str, Any] | None, dom: str) -> bool:
    return bool(valid_shots(station_entry(manifest, dom)))


def stage0_shots_tuple(manifest: dict[str, Any] | None, dom: str) -> list[list[Any]]:
    """Compact shot tuples for `stage0-index.json` `rec[7]` (empty list when station has no shots)."""
    ent = station_entry(manifest, dom)
    shots = valid_shots(ent)
    if not shots:
        return []
    out: list[list[Any]] = []
    for sh in shots[:3]:
        cap = fmt_captured_cst(str(sh.get("captured_at") or (ent or {}).get("captured_at") or ""))
        out.append([
            sh["file"],
            sanitize_public_text(sh.get("label") or "模型广场实拍", 40) or "模型广场实拍",
            int(sh.get("width") or 1280),
            int(sh.get("height") or 800),
            "redacted" if str(sh.get("auth_mode") or "public") != "public" else "public",
            cap,
            _safe_http_url(sh.get("source_url")),
            sanitize_public_text(sh.get("note") or "", 100),
        ])
    return out


def copy_shots_to_dist(
    manifest: dict[str, Any] | None,
    data_dir: Path,
    dist_dir: Path,
    base_url: str = "/shots",
) -> int:
    """When `base_url` is local (`/...`), copy ONLY manifest-referenced `.webp` files and prune stale files."""
    if not base_url.startswith("/"):
        return 0
    src_root = (data_dir / "shots").resolve()
    sub = base_url.strip("/") or "shots"
    dst_root = (dist_dir / sub).resolve()
    # Guard against degenerate base_url resolving outside dist_dir
    if not dst_root.is_relative_to(dist_dir.resolve()):
        return 0

    refs: set[str] = set()
    sts = (manifest or {}).get("stations")
    if isinstance(sts, dict):
        for ent in sts.values():
            for sh in valid_shots(ent):
                refs.add(sh["file"])

    copied: set[Path] = set()
    if src_root.is_dir():
        for rel in sorted(refs):
            src = (src_root / rel).resolve()
            if not src.is_relative_to(src_root) or not src.is_file():
                continue
            dst = (dst_root / rel).resolve()
            if not dst.is_relative_to(dst_root):
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            copied.add(dst)

    # Prune stale files and empty directories under dst_root
    if dst_root.is_dir():
        for f in list(dst_root.rglob("*")):
            if f.is_file() and f.resolve() not in copied:
                try:
                    f.unlink()
                except OSError:
                    pass
        for d in sorted((p for p in dst_root.rglob("*") if p.is_dir()), key=lambda p: len(p.parts), reverse=True):
            try:
                if not any(d.iterdir()):
                    d.rmdir()
            except OSError:
                pass
        if not copied:
            try:
                if not any(dst_root.iterdir()):
                    dst_root.rmdir()
            except OSError:
                pass
    return len(copied)


def _clean_announcements(raw_list: Any, limit: int = 3) -> list[dict[str, str]]:
    if not isinstance(raw_list, list):
        return []
    out: list[dict[str, str]] = []
    for it in raw_list:
        if not isinstance(it, dict):
            continue
        title = sanitize_public_text(it.get("title") or "", 80)
        excerpt = sanitize_public_text(it.get("excerpt") or it.get("content") or "", 180)
        if not title and not excerpt:
            continue
        dt_raw = str(it.get("date") or it.get("publishDate") or it.get("publish_date") or "").strip()
        m_dt = re.match(r"^(20[2-3]\d-\d{2}-\d{2})", dt_raw)
        dt = m_dt.group(1) if m_dt else ""
        kind = str(it.get("type") or "info").lower()
        if kind not in _ANN_TYPES:
            kind = "info"
        out.append({"date": dt, "title": title or excerpt[:48], "excerpt": excerpt, "type": kind})
        if len(out) >= limit:
            break
    return out


def _shot_src(base_url: str, rel_file: str) -> str:
    encoded = "/".join(quote(seg, safe="._-") for seg in rel_file.split("/"))
    return f"{base_url.rstrip('/')}/{encoded}"


def _shot_meta_attrs(
    dom: str,
    sh: dict[str, Any],
    shot_entry: dict[str, Any] | None,
    base_url: str,
) -> dict[str, Any]:
    label = sanitize_public_text(sh.get("label") or "模型广场实拍", 40) or "模型广场实拍"
    w = max(320, min(2560, int(sh.get("width") or 1280)))
    h = max(200, min(1600, int(sh.get("height") or 800)))
    is_public = str(sh.get("auth_mode") or "public") == "public"
    cap = fmt_captured_cst(str(sh.get("captured_at") or (shot_entry or {}).get("captured_at") or ""))
    src_url = _safe_http_url(sh.get("source_url"))
    note = sanitize_public_text(sh.get("note") or "", 120)
    src = _shot_src(base_url, sh["file"])
    meta_txt = (f"实拍于 {cap}（北京时间）" if cap else "站内实拍") + (f" · {note}" if note else "")
    return {
        "label": label, "w": w, "h": h, "is_public": is_public,
        "cap": cap, "src_url": src_url, "src": src, "meta_txt": meta_txt,
        "title": f"{dom} · {label}",
    }


def render_peek_trigger(
    dom: str,
    shot_entry: dict[str, Any] | None,
    *,
    base_url: str = "/shots",
) -> str:
    """Quiet hairline ghost button for `.st-meta` that opens the Lightbox directly (only when a WebP shot exists)."""
    shots = valid_shots(shot_entry)
    if not shots:
        return ""
    m = _shot_meta_attrs(dom, shots[0], shot_entry, base_url)
    return (
        f'<button type="button" class="peek-btn" data-shot-zoom '
        f'data-src="{E(m["src"])}" data-title="{E(m["title"])}" '
        f'data-meta="{E(m["meta_txt"])}" data-url="{E(m["src_url"])}" '
        f'aria-label="免登录查看 {E(dom)} 站内实拍">站内实拍</button>'
    )


def render_station_peek(
    dom: str,
    st: dict[str, Any] | None,
    groups: list[dict[str, Any]] | None,
    shot_entry: dict[str, Any] | None,
    *,
    base_url: str = "/shots",
    in_raw: bool = False,
) -> str:
    """Render the no-login station peek body (`shots` + `announcements`/`notice` + top-6 selectable groups).

    Returns "" when the station has no shots, no announcements/notice, and no selectable group descriptions.
    Never emits `<h2>` (uses `<h3>` internally so `/site/<dom>/` keeps every `<h2>` strictly inside `.sec-head`).
    """
    st = st or {}
    groups = list(groups or [])
    shots = valid_shots(shot_entry)[:4]

    raw_anns = (shot_entry or {}).get("announcements") or st.get("announcements")
    anns = _clean_announcements(raw_anns, limit=3)
    notice = sanitize_public_text((shot_entry or {}).get("notice_excerpt") or st.get("notice_excerpt") or "", 240)

    sel_groups = [g for g in groups if isinstance(g, dict) and g.get("selectable")]
    has_group_desc = any(sanitize_public_text(g.get("desc") or "", 120) for g in sel_groups)

    if not (shots or anns or notice or has_group_desc):
        return ""

    parts: list[str] = []

    # 1. Redacted WebP Screenshot Gallery
    if shots:
        cards: list[str] = []
        for sh in shots:
            m = _shot_meta_attrs(dom, sh, shot_entry, base_url)
            auth_lbl = "公开页实拍" if m["is_public"] else "脱敏实拍"
            auth_cls = "ok" if m["is_public"] else "info"
            ext_link = (
                f'<a class="ext" href="{E(m["src_url"])}" rel="nofollow noopener" target="_blank">原站页面 →</a>'
                if m["src_url"] else ""
            )
            alt_txt = f'{dom} {m["label"]}' + (f'（实拍于 {m["cap"]}）' if m["cap"] else "")
            cards.append(
                '<figure class="shot-card">'
                f'<div class="shot-h"><span class="shot-lbl">{E(m["label"])}</span>'
                f'<span class="shot-auth {auth_cls}">{E(auth_lbl)}</span></div>'
                f'<button type="button" class="shot-thumb" data-shot-zoom '
                f'data-src="{E(m["src"])}" data-title="{E(m["title"])}" '
                f'data-meta="{E(m["meta_txt"])}" data-url="{E(m["src_url"])}" '
                f'aria-label="放大查看 {E(dom)} {E(m["label"])}">'
                f'<img loading="lazy" decoding="async" width="{m["w"]}" height="{m["h"]}" src="{E(m["src"])}" alt="{E(alt_txt)}">'
                '<span class="shot-zoom-pill" aria-hidden="true">点击放大</span>'
                '</button>'
                f'<figcaption class="shot-foot">'
                f'<span class="shot-ts">{("实拍于 " + E(m["cap"])) if m["cap"] else "站内页面实拍"}</span>{ext_link}'
                '</figcaption>'
                '</figure>'
            )
        single_cls = " single" if len(cards) == 1 else ""
        parts.append(
            '<div class="peek-block peek-shots">'
            '<div class="peek-h"><h3>站内实拍快照</h3>'
            '<span class="muted">免登录预览模型广场 / 定价页 · 点击图片可放大</span></div>'
            f'<div class="shot-grid{single_cls}">{"".join(cards)}</div>'
            '<p class="peek-note muted">仅作拍摄当时页面留证，已自动脱敏处理；最新价格与分组规则请以原站或下方实时核价为准。</p>'
            '</div>'
        )

    # 2. Announcements & Pricing Notice
    if anns or notice:
        ann_html = ""
        if anns:
            lis: list[str] = []
            for a in anns:
                tlbl, tcls = _ANN_TYPES.get(a["type"], ("公告", "info"))
                dt_html = f'<time class="ann-dt">{E(a["date"])}</time>' if a["date"] else ""
                ex_html = (
                    f'<p class="ann-ex">{E(a["excerpt"])}</p>'
                    if a["excerpt"] and a["excerpt"] != a["title"] else ""
                )
                lis.append(
                    '<li class="ann-item">'
                    f'<div class="ann-meta">{dt_html}<span class="ann-k {tcls}">{E(tlbl)}</span>'
                    f'<b class="ann-t">{E(a["title"])}</b></div>{ex_html}</li>'
                )
            ann_html = f'<ul class="ann-list">{"".join(lis)}</ul>'
        notice_html = (
            f'<div class="peek-notice"><b>站内公告摘要：</b><span>{E(notice)}</span></div>'
            if notice else ""
        )
        parts.append(
            '<div class="peek-block peek-ann">'
            '<div class="peek-h"><h3>站内公告 &amp; 计费说明</h3>'
            '<span class="muted">取自站点公开公告接口，已过滤隐私与链接</span></div>'
            f'{ann_html}{notice_html}</div>'
        )

    # 3. Selectable Groups Glance (top 6)
    if sel_groups:
        def _grp_rank(g: dict[str, Any]) -> tuple:
            nm = str(g.get("name") or "")
            has_d = 0 if sanitize_public_text(g.get("desc") or "", 80) else 1
            is_def = 0 if nm.lower() == "default" else 1
            ratio = float(g["ratio"]) if isinstance(g.get("ratio"), (int, float)) else 99.0
            return (has_d, is_def, ratio, nm.lower())

        top_groups = sorted(sel_groups, key=_grp_rank)[:6]
        g_cards: list[str] = []
        for g in top_groups:
            nm = str(g.get("name") or "")[:40]
            ratio = g.get("ratio")
            ratio_txt = f"×{ratio:g}" if isinstance(ratio, (int, float)) else ""
            raw_desc = sanitize_public_text(g.get("desc") or "", 96)
            badge_txt, plain_txt = CM.explain_group(nm, str(g.get("desc") or ""), g.get("caveats") or ())
            b_cls = DB.GROUP_BADGE_CLS.get(badge_txt, "")
            g_cards.append(
                '<div class="grp-item">'
                f'<div class="grp-top"><code class="grp-name">{E(nm)}</code>'
                + (f'<span class="grp-ratio">{E(ratio_txt)}</span>' if ratio_txt else "")
                + f'<span class="grp-k {E(b_cls or "std")}">{E(badge_txt)}</span></div>'
                f'<p class="grp-desc">{E(raw_desc or plain_txt)}</p>'
                '</div>'
            )
        more_html = (
            ""
            if in_raw
            else f'<a class="grp-more" href="#sec-raw">{E(f"查看全部 {len(groups)} 个分组 →" if len(groups) > len(top_groups) else "查看原始分组参数 →")}</a>'
        )
        parts.append(
            '<div class="peek-block grp-peek">'
            f'<div class="peek-h"><h3>分组倍率与说明速览 <small>展示 {len(top_groups)} / {len(groups)} 个分组</small></h3>'
            f'{more_html}</div>'
            f'<div class="grp-grid">{"".join(g_cards)}</div>'
            '</div>'
        )

    return f'<div class="peek-wrap" id="peek-panel">{"".join(parts)}</div>'


def render_peek_drawer(
    dom: str,
    st: dict[str, Any] | None,
    groups: list[dict[str, Any]] | None,
    shot_entry: dict[str, Any] | None,
    *,
    base_url: str = "/shots",
) -> str:
    """Collapsed-by-default `<details class="groups peek-fold">` for `#sec-raw` (never auto-expanded on load)."""
    inner = render_station_peek(dom, st, groups, shot_entry, base_url=base_url, in_raw=True)
    if not inner:
        return ""
    shots = valid_shots(shot_entry)
    anns = _clean_announcements((shot_entry or {}).get("announcements") or (st or {}).get("announcements"), limit=3)
    notice = sanitize_public_text((shot_entry or {}).get("notice_excerpt") or (st or {}).get("notice_excerpt") or "", 240)
    if shots:
        cap_date = fmt_captured_cst(str(shots[0].get("captured_at") or (shot_entry or {}).get("captured_at") or ""))[:10]
        dt_part = f" · 实拍于 {cap_date}" if cap_date else ""
        summary = (
            f"站内实拍快照与近期公告（点击展开{dt_part}）"
            if (anns or notice)
            else f"站内实拍快照（点击展开{dt_part}）"
        )
    else:
        summary = "站内近期公告与分组说明（点击展开）"
    return f'<details class="groups peek-fold"><summary>{E(summary)}</summary>{inner}</details>'
