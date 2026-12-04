"""Site-wide activity, charity, free-token & sponsor feed (`dist/deals-feed.json`) — pure Python stdlib.

Aggregates 3 aligned user-facing tabs (`charity` 公益站点, `free` 免费送 Token / 签到领额度,
`promo` 近期活动 / 7 日降价) plus config-driven anti-spoof sponsors, and renders the compact
homepage activity + ad-slot strip (`render_home_activity_strip`).
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timedelta, timezone
from html import escape as _esc
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

import community as CMTY
import merchants as MC
import shots_panel as SHP

CST = timezone(timedelta(hours=8))

CHARITY_RE = re.compile(
    r"公益|慈善|免费公益|公益站|公益\s*api|公益中转|charity|non-?profit|public\s+welfare",
    re.I,
)
PROMO_POS_RE = re.compile(
    r"免费|白嫖|福利|签到|赠送|送额度|特惠|折扣|打折|降价|优惠|活动|抽奖|满赠|限时|公益|首充|"
    r"(?:[一二三四五六七八九半\d.]+\s*折)|bonus|promo|discount|giveaway|top-?up\s*offer",
    re.I,
)
PROMO_NEG_RE = re.compile(
    r"暂停.{0,6}注册|关闭.{0,6}注册|停止注册|停服|下线|维护|故障|涨价|价格上调|风控收紧|封号|违规|跑路|"
    r"恢复原价|倍率翻倍|价格翻倍|停止.{0,6}优惠|优惠.{0,6}结束|discount.{0,18}end|resume.{0,18}original\s+price",
    re.I,
)
FLAGSHIP_RE = re.compile(
    r"(?:^|/)(?:claude|gpt-|o[134](?:-|$)|deepseek|gemini|kimi|qwen|glm-|grok)",
    re.I,
)
CHAT_FREE_CORE_RE = re.compile(
    r"(?:^|/)(?:deepseek|gemini|gpt(?:-|$|\d)|claude|qwen|glm|kimi|gemma|llama|grok|o[134](?:-|$))",
    re.I,
)
OBSCURE_UTIL_RE = re.compile(
    r"(?:^|[\s/_:-])(?:mj\b|midjourney|inpaint|custom.?zoom|rerank|reranker|embed|embedding|"
    r"tts|whisper|speech|asr|moderation|upscale|variation|blend|describe|omni-moderation)",
    re.I,
)
MEDIA_UTIL_RE = re.compile(
    r"(?:^|[\s/_:-])(?:image|video|imagine|flux|dall-?e|sora|veo|kling|vidu|wanx|seedance|"
    r"sdxl|stable-?diffusion|music|suno|audio)",
    re.I,
)

CAP_CHARITY = 18
CAP_FREE_TAB = 24
CAP_PROMO_TAB = 22
CAP_TOTAL = 64
CAP_SPONSORS = 6


def _e(s: Any) -> str:
    return _esc("" if s is None else str(s), quote=True)


def _score_val(st: dict[str, Any]) -> tuple[float, str]:
    sc = st.get("score")
    if sc is None:
        return 0.0, "D"
    if hasattr(sc, "total"):
        return float(sc.total), str(getattr(sc, "grade", "B"))
    if isinstance(sc, dict):
        return float(sc.get("total") or 0.0), str(sc.get("grade") or "B")
    return float(sc), "B"


def _parse_iso(raw: Any) -> datetime | None:
    s = str(raw or "").strip()
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError:
        return None


def _fmt_cny(v: float) -> str:
    if v >= 10:
        return f"¥{v:.1f}".rstrip("0").rstrip(".")
    if v >= 0.1:
        return f"¥{v:.2f}".rstrip("0").rstrip(".")
    return f"¥{v:.4f}".rstrip("0").rstrip(".")


def _extract_token_cny(val: Any) -> float | None:
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        return float(val) if val > 0 else None
    if isinstance(val, list) and len(val) >= 2:
        if str(val[0] or "token") != "token":
            return None
        px = val[1]
        return float(px) if isinstance(px, (int, float)) and not isinstance(px, bool) and px > 0 else None
    if isinstance(val, dict):
        for k in ("input_cny", "price_cny", "cny"):
            px = val.get(k)
            if isinstance(px, (int, float)) and not isinstance(px, bool) and px > 0:
                return float(px)
    return None


def free_model_tier(model_name: str) -> int:
    """Quality tier for ¥0 free models: 0=core chat LLM, 1=other LLM, 2=media, 3=mj/embed/tts utilities."""
    s = str(model_name or "").strip()
    if not s:
        return 3
    if OBSCURE_UTIL_RE.search(s):
        return 3
    if MEDIA_UTIL_RE.search(s):
        return 2
    if CHAT_FREE_CORE_RE.search(s):
        return 0
    return 1


def is_promo_text(title: str, summary: str) -> bool:
    """True when text signals a positive promo/activity/freebie and contains zero negative-intent terms."""
    combined = f"{title} {summary}".strip()
    if not combined:
        return False
    if PROMO_NEG_RE.search(combined):
        return False
    return bool(PROMO_POS_RE.search(combined))


def _load_json_list(path: Path, keys: tuple[str, ...]) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return []
    raw: Any = obj
    if isinstance(obj, dict):
        raw = []
        for k in keys:
            if isinstance(obj.get(k), list):
                raw = obj[k]
                break
    return [x for x in raw if isinstance(x, dict)] if isinstance(raw, list) else []


def _load_curated(data_dir: Path | None) -> list[dict[str, Any]]:
    return _load_json_list(data_dir / "curated-deals.json", ("items",)) if data_dir else []


def _extract_domain(raw_dom: Any, href: str) -> str:
    d = str(raw_dom or "").strip().lower()
    if d:
        return d
    if href.startswith("/site/"):
        seg = href[len("/site/"):].split("/", 1)[0].strip().lower()
        return seg
    if href.startswith("https://"):
        host = (urlsplit(href).hostname or "").strip().lower()
        return host
    return ""


def _is_safe_sponsor_href(href: str) -> bool:
    if not href or any(ch.isspace() for ch in href):
        return False
    low = href.lower()
    if "javascript:" in low or "data:" in low:
        return False
    if href.startswith("/site/"):
        return len(href) > len("/site/")
    if href.startswith("https://"):
        sp = urlsplit(href)
        return bool(sp.netloc and "." in sp.netloc)
    return False


def _load_sponsors(
    cfg: dict[str, Any] | None,
    data_dir: Path | None,
    verif_map: dict[str, dict[str, Any]],
    today_cst: str,
) -> list[dict[str, Any]]:
    """Load, sanitize and anti-spoof filter config/data sponsors."""
    raw: list[dict[str, Any]] = []
    if isinstance(cfg, dict) and isinstance(cfg.get("sponsors"), list):
        raw.extend(x for x in cfg["sponsors"] if isinstance(x, dict))
    if data_dir is not None:
        raw.extend(_load_json_list(data_dir / "sponsors.json", ("sponsors", "items")))

    out: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for sp in raw:
        exp = str(sp.get("expires_at") or "").strip()
        if exp and exp < today_cst:
            continue
        href = str(sp.get("href") or "").strip()
        if not _is_safe_sponsor_href(href):
            continue
        dom = _extract_domain(sp.get("domain"), href)
        # Hard anti-spoof: never render a fake/suspect/downgraded or suspended sponsor
        if dom:
            vr = verif_map.get(dom) or verif_map.get(dom.lower())
            if str((vr or {}).get("verdict") or "").lower() in ("fake", "suspect", "downgraded"):
                continue
            if data_dir is not None:
                m_map = MC.load_merchants(data_dir)
                if (m_map.get(dom) or {}).get("status") in ("suspended", "revoked"):
                    continue
        title = SHP.sanitize_public_text(sp.get("title") or "", 56)
        desc = SHP.sanitize_public_text(sp.get("desc") or "", 140)
        tag = SHP.sanitize_public_text(sp.get("tag") or "赞助", 12) or "赞助"
        if not title:
            continue
        key = (href, title)
        if key in seen:
            continue
        seen.add(key)
        sp_id = hashlib.sha1(f"sp:{href}:{title}".encode("utf-8")).hexdigest()[:8]
        out.append({
            "id": sp_id,
            "tag": tag,
            "title": title,
            "desc": desc,
            "href": href,
            "domain": dom,
            "external": href.startswith("https://"),
        })
        if len(out) >= CAP_SPONSORS:
            break
    return out


def _make_item(
    *,
    cat: str,
    tab: str,
    tag: str,
    dom: str,
    st: dict[str, Any],
    verified: bool,
    date_s: str,
    title: str,
    summary: str,
) -> dict[str, Any]:
    score_num, grade = _score_val(st)
    name = SHP.sanitize_public_text(st.get("display_name") or dom, 32) or dom
    clean_title = SHP.sanitize_public_text(title, 84) or name
    clean_sum = SHP.sanitize_public_text(summary, 180)
    raw_id = f"{cat}:{dom}:{date_s}:{clean_title[:32]}"
    item_id = hashlib.sha1(raw_id.encode("utf-8")).hexdigest()[:10]
    return {
        "id": item_id,
        "cat": cat,
        "tab": tab,
        "tag": tag,
        "domain": dom,
        "name": name,
        "grade": grade,
        "score": round(score_num, 1),
        "verified": bool(verified),
        "date": date_s[:10],
        "title": clean_title,
        "summary": clean_sum,
        "href": f"/site/{quote(dom, safe='.-_')}/",
    }


def _date_for_station(st: dict[str, Any], today_cst: str) -> str:
    fetched = st.get("fetched_at")
    return fetched.astimezone(CST).strftime("%Y-%m-%d") if isinstance(fetched, datetime) else today_cst


def build_deals_feed(
    stations: dict[str, dict[str, Any]],
    by_station: dict[str, list[Any]],
    changes: list[dict[str, Any]] | None = None,
    *,
    verif_map: dict[str, dict[str, Any]] | None = None,
    shots_manifest: dict[str, Any] | None = None,
    now: datetime | None = None,
    data_dir: Path | None = None,
    cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build compact, anti-spoof, sanitized `deals-feed.json` across charity / free / promo + sponsors."""
    now = now or datetime.now(timezone.utc)
    today_cst = now.astimezone(CST).strftime("%Y-%m-%d")
    verif_map = verif_map or {}
    shots_sts = (shots_manifest or {}).get("stations") if isinstance(shots_manifest, dict) else {}
    shots_sts = shots_sts if isinstance(shots_sts, dict) else {}
    changes = changes if isinstance(changes, list) else []

    # 1. Hard anti-spoof & quality gate
    eligible: dict[str, dict[str, Any]] = {}
    verified_doms: set[str] = set()
    for dom, st in (stations or {}).items():
        if not isinstance(st, dict):
            continue
        vr = verif_map.get(dom) or verif_map.get(dom.lower())
        vd = str((vr or {}).get("verdict") or "").lower()
        if vd in ("fake", "downgraded"):
            continue
        if int(st.get("consecutive_failures") or 0) >= 2:
            continue
        sc_val, _ = _score_val(st)
        if sc_val < 50.0:
            continue
        eligible[dom] = st
        if vd in ("authentic", "verified_live"):
            verified_doms.add(dom)

    # 2. Bucket 1: Charity / Welfare Relays (`tab="charity"`, up to CAP_CHARITY)
    charity_cands: list[tuple[tuple, dict[str, Any]]] = []
    for dom, st in eligible.items():
        name_s = str(st.get("display_name") or dom)
        sys_s = str(st.get("system_name") or "")
        is_charity_site = bool(CHARITY_RE.search(f"{name_s} {sys_s}"))

        charity_groups: list[str] = []
        for g in (st.get("groups") or []):
            if not isinstance(g, dict) or not g.get("selectable"):
                continue
            gn = str(g.get("name") or "").strip()
            gd = str(g.get("desc") or "").strip()
            if not gn:
                continue
            if CHARITY_RE.search(f"{gn} {gd}") or (g.get("welfare") and g.get("ratio") == 0):
                if gn not in charity_groups:
                    charity_groups.append(gn)

        ent = shots_sts.get(dom) or shots_sts.get(dom.lower()) or {}
        charity_ann: tuple[str, str, str] | None = None
        for a in list(ent.get("announcements") or []) + list(st.get("announcements") or []):
            if not isinstance(a, dict):
                continue
            t_raw = str(a.get("title") or "").strip()
            e_raw = str(a.get("excerpt") or a.get("content") or "").strip()
            comb = f"{t_raw} {e_raw}".strip()
            if comb and CHARITY_RE.search(comb) and not PROMO_NEG_RE.search(comb):
                dt_a = str(a.get("date") or a.get("publishDate") or "")[:10]
                if charity_ann is None or dt_a > charity_ann[0]:
                    charity_ann = (dt_a, t_raw or e_raw[:48], e_raw or t_raw)
        if charity_ann is None:
            notice_raw = str(ent.get("notice_excerpt") or st.get("notice_excerpt") or "").strip()
            if notice_raw and CHARITY_RE.search(notice_raw) and not PROMO_NEG_RE.search(notice_raw):
                dt_a = str(ent.get("captured_at") or "")[:10] or today_cst
                charity_ann = (dt_a, f"{name_s} 公益福利说明", notice_raw)

        if not (is_charity_site or charity_groups or charity_ann):
            continue

        extras: list[str] = []
        if st.get("checkin_enabled"):
            extras.append("每日签到送额度")
        if st.get("email_verification") is False:
            extras.append("免邮箱秒注册")
        if st.get("web_playground"):
            extras.append("支持网页直聊")

        if is_charity_site:
            title = f"{name_s} · 公益中转站"
            base = (
                f"公益中转站 · 含公益分组（{'、'.join(charity_groups[:2])}）"
                if charity_groups else "公益中转站 · 提供免费/公益分组"
            )
            summary = " · ".join([base] + extras[:2])
            dt_s = _date_for_station(st, today_cst)
            src_prio = 0
        elif charity_groups:
            shown_g = "、".join(charity_groups[:2])
            title = f"{name_s} 开放公益福利分组"
            summary = " · ".join([f"提供公益福利分组（如 {shown_g}）"] + extras[:2])
            dt_s = _date_for_station(st, today_cst)
            src_prio = 1
        else:
            assert charity_ann is not None
            dt_s, t_raw, e_raw = charity_ann
            title = t_raw or f"{name_s} 公益福利说明"
            summary = e_raw or title
            dt_s = dt_s or _date_for_station(st, today_cst)
            src_prio = 2

        sc_val, _ = _score_val(st)
        ver = dom in verified_doms
        item = _make_item(
            cat="charity", tab="charity", tag="公益站点", dom=dom, st=st,
            verified=ver, date_s=dt_s, title=title, summary=summary,
        )
        charity_cands.append(((0 if ver else 1, src_prio, -sc_val, dom), item))

    charity_cands.sort(key=lambda pair: pair[0])
    charity_items = [it for _, it in charity_cands[:CAP_CHARITY]]

    # 3. Bucket 2a: Explicit ¥0 Free Models / 0-Ratio Groups (`tab="free"`, chat/flagship models first!)
    free_cands: list[tuple[tuple, dict[str, Any]]] = []
    for dom, st in eligible.items():
        qs = by_station.get(dom) or []
        free_models: list[str] = []
        seen_m: set[str] = set()
        for q in qs:
            is_f = bool(getattr(q, "free", False) or getattr(q, "is_free", False))
            if not is_f:
                kind = getattr(q, "kind", "token")
                if kind == "token" and getattr(q, "input_cny", None) == 0 and getattr(q, "output_cny", 0) in (0, None):
                    is_f = True
                elif kind == "call" and getattr(q, "call_cny", None) == 0:
                    is_f = True
            if is_f:
                m_nm = str(getattr(q, "canonical", None) or getattr(q, "model", "")).strip()
                if m_nm and m_nm not in seen_m:
                    seen_m.add(m_nm)
                    free_models.append(m_nm)
        zero_grps = [
            str(g.get("name") or "").strip()
            for g in (st.get("groups") or [])
            if isinstance(g, dict) and g.get("selectable") and g.get("ratio") == 0 and str(g.get("name") or "").strip()
        ]
        if not free_models and not zero_grps:
            continue
        # Strongly prioritize chat/flagship LLMs over media or mj-inpaint/embed/tts utilities
        free_models.sort(key=lambda m: (free_model_tier(m), len(m), m))
        best_tier = min((free_model_tier(m) for m in free_models), default=1)
        n_chat_core = sum(1 for m in free_models if free_model_tier(m) == 0)

        name_s = str(st.get("display_name") or dom)
        if free_models:
            display_models = [m for m in free_models if free_model_tier(m) < 3] or free_models
            shown = "、".join(display_models[:3])
            suffix = " 等" if len(free_models) > len(display_models[:3]) else ""
            title = f"{name_s} 含 {len(free_models)} 款 ¥0 免费模型"
            summary = f"含 {len(free_models)} 款 ¥0 免费模型：{shown}{suffix}"
        else:
            shown_g = "、".join(zero_grps[:2])
            title = f"{name_s} 开放 0 倍率免费分组"
            summary = f"开放 0 倍率可选分组：{shown_g}（具体可用模型与额度以站内实时页为准）"

        sc_val, _ = _score_val(st)
        ver = dom in verified_doms
        dt_s = _date_for_station(st, today_cst)
        item = _make_item(
            cat="free", tab="free", tag="免费送Token", dom=dom, st=st,
            verified=ver, date_s=dt_s, title=title, summary=summary,
        )
        # Tier dominates: chat-model stations always outrank non-chat mj/embed/tts utility stations
        free_cands.append(((best_tier, 0 if ver else 1, -sc_val, -min(n_chat_core, 12), -min(len(free_models), 12), dom), item))

    free_cands.sort(key=lambda pair: pair[0])
    free_items = [it for _, it in free_cands[:CAP_FREE_TAB]]

    # 4. Bucket 2b: New-User Free Token Credits & Daily Check-in (`tab="free"`)
    checkin_cands: list[tuple[tuple, dict[str, Any]]] = []
    for dom, st in eligible.items():
        has_ck = bool(st.get("checkin_enabled"))
        gift_usd = st.get("new_user_usd")
        has_gift = (
            (isinstance(gift_usd, (int, float)) and not isinstance(gift_usd, bool) and gift_usd > 0)
            or (isinstance(st.get("quota_for_new_user"), (int, float)) and st["quota_for_new_user"] > 0)
        )
        if not (has_ck or has_gift):
            continue
        bits: list[str] = []
        if has_gift:
            if isinstance(gift_usd, (int, float)) and gift_usd > 0:
                bits.append(f"新户送 ${gift_usd:g} 免费 Token 额度")
            else:
                bits.append("新户送免费 Token 额度")
        if has_ck:
            bits.append("每日签到送额度")
        no_mail = st.get("email_verification") is False
        if no_mail:
            bits.append("免邮箱秒注册")
        if st.get("web_playground"):
            bits.append("支持网页直聊")
        name_s = str(st.get("display_name") or dom)
        if has_ck and has_gift:
            title = f"{name_s} 新户送免费 Token + 每日签到"
            tag_lbl = "免费送Token"
        elif has_gift:
            title = f"{name_s} 新户送免费 Token 额度"
            tag_lbl = "免费送Token"
        else:
            title = f"{name_s} 每日签到送额度"
            tag_lbl = "签到领额度"
        sc_val, _ = _score_val(st)
        ver = dom in verified_doms
        dt_s = _date_for_station(st, today_cst)
        item = _make_item(
            cat="checkin", tab="free", tag=tag_lbl, dom=dom, st=st,
            verified=ver, date_s=dt_s, title=title, summary=" · ".join(bits),
        )
        checkin_cands.append(((0 if ver else 1, 0 if (has_ck and has_gift) else (1 if has_gift else 2), 0 if no_mail else 1, -sc_val, dom), item))

    checkin_cands.sort(key=lambda pair: pair[0])
    checkin_items = [it for _, it in checkin_cands[:CAP_FREE_TAB]]

    # 5. Bucket 3a: Recent Promos / Activities / Curated Deals (`tab="promo"`)
    promo_cands: list[tuple[tuple, dict[str, Any]]] = []
    promo_seen: set[str] = set()

    for c in _load_curated(data_dir):
        dom = str(c.get("domain") or "").strip().lower()
        if not dom or dom in promo_seen or dom not in eligible:
            continue
        exp = str(c.get("expires_at") or "").strip()
        if exp and exp < today_cst:
            continue
        t_raw = str(c.get("title") or "").strip()
        s_raw = str(c.get("summary") or "").strip()
        if not is_promo_text(t_raw, s_raw):
            continue
        dt_s = str(c.get("date") or today_cst)[:10]
        sc_val, _ = _score_val(eligible[dom])
        ver = dom in verified_doms
        item = _make_item(
            cat="promo", tab="promo", tag="近期活动", dom=dom, st=eligible[dom],
            verified=ver, date_s=dt_s, title=t_raw, summary=s_raw,
        )
        promo_seen.add(dom)
        promo_cands.append(((0, 0 if ver else 1, -sc_val, dom), item))

    for dom, st in eligible.items():
        if dom in promo_seen:
            continue
        ent = shots_sts.get(dom) or shots_sts.get(dom.lower()) or {}
        raw_anns = list(ent.get("announcements") or []) + list(st.get("announcements") or [])
        best_ann: tuple[str, str, str] | None = None
        for a in raw_anns:
            if not isinstance(a, dict):
                continue
            t_raw = str(a.get("title") or "").strip()
            e_raw = str(a.get("excerpt") or a.get("content") or "").strip()
            if not is_promo_text(t_raw, e_raw):
                continue
            dt_s = str(a.get("date") or a.get("publishDate") or "")[:10]
            if best_ann is None or dt_s > best_ann[0]:
                best_ann = (dt_s, t_raw or e_raw[:48], e_raw or t_raw)
        if best_ann is None:
            notice_raw = str(ent.get("notice_excerpt") or st.get("notice_excerpt") or "").strip()
            if notice_raw and is_promo_text("", notice_raw):
                dt_s = str(ent.get("captured_at") or "")[:10] or today_cst
                name_s = str(st.get("display_name") or dom)
                best_ann = (dt_s, f"{name_s} 站内活动与福利公告", notice_raw)
        if best_ann is not None:
            dt_s, t_raw, e_raw = best_ann
            sc_val, _ = _score_val(st)
            ver = dom in verified_doms
            item = _make_item(
                cat="promo", tab="promo", tag="近期活动", dom=dom, st=st,
                verified=ver, date_s=dt_s or today_cst, title=t_raw, summary=e_raw,
            )
            promo_seen.add(dom)
            promo_cands.append(((1, 0 if ver else 1, -sc_val, dom), item))

    promo_cands.sort(
        key=lambda pair: (
            pair[0][0],
            pair[0][1],
            -(int(pair[1]["date"].replace("-", "")) if re.match(r"^\d{4}-\d{2}-\d{2}$", pair[1]["date"]) else 0),
            -pair[1]["score"],
            pair[1]["domain"],
        )
    )
    promo_items = [it for _, it in promo_cands[:CAP_PROMO_TAB]]

    # 6. Bucket 3b: Verified 7-Day Real Price Drops (`tab="promo"`, 20% <= drop <= 95%)
    best_drop_by_dom: dict[str, tuple[tuple, dict[str, Any]]] = {}
    for ch in changes:
        if not isinstance(ch, dict) or ch.get("type") != "down":
            continue
        dom = str(ch.get("domain") or "").strip().lower()
        st = eligible.get(dom)
        if st is None:
            continue
        dt = _parse_iso(ch.get("run_at"))
        if dt is None:
            continue
        age_sec = (now - dt).total_seconds()
        if age_sec > 7 * 86400 or age_sec < -86400:
            continue
        old_px = _extract_token_cny(ch.get("old"))
        new_px = _extract_token_cny(ch.get("new"))
        if not old_px or not new_px or new_px >= old_px:
            continue
        drop_pct = (old_px - new_px) / old_px * 100.0
        if drop_pct < 20.0 or drop_pct > 95.0:
            continue
        model = str(ch.get("model") or "").strip()
        if not model:
            continue
        is_flag = bool(FLAGSHIP_RE.search(model))
        ver = dom in verified_doms
        sc_val, _ = _score_val(st)
        dt_s = dt.astimezone(CST).strftime("%Y-%m-%d")
        pct_i = int(round(drop_pct))
        name_s = str(st.get("display_name") or dom)
        item = _make_item(
            cat="drop", tab="promo", tag="近期降价", dom=dom, st=st,
            verified=ver, date_s=dt_s,
            title=f"{name_s} · {model} 降价 {pct_i}%",
            summary=f"{model} 降价 {pct_i}%（{_fmt_cny(old_px)} → {_fmt_cny(new_px)} / 1M）",
        )
        rank = (0 if is_flag else 1, 0 if ver else 1, -sc_val, -drop_pct, dom)
        prev = best_drop_by_dom.get(dom)
        if prev is None or rank < prev[0]:
            best_drop_by_dom[dom] = (rank, item)

    drop_items = [it for _, it in sorted(best_drop_by_dom.values(), key=lambda pair: pair[0])[:CAP_PROMO_TAB]]

    # 7. Interleave verified merchant notices + organic buckets while honoring per-tab caps
    merchant_items = (
        MC.active_notices_for_deals(data_dir, verif_map=verif_map, stations=stations, now=now)
        if data_dir is not None else []
    )
    tab_caps = {"charity": CAP_CHARITY, "free": CAP_FREE_TAB, "promo": CAP_PROMO_TAB}
    tab_used = {"charity": 0, "free": 0, "promo": 0}
    buckets = [merchant_items, charity_items, free_items, promo_items, checkin_items, drop_items]
    items: list[dict[str, Any]] = []
    seen_key: set[tuple[str, str]] = set()
    idx_ptrs = [0] * len(buckets)
    while len(items) < CAP_TOTAL:
        progressed = False
        for bi, b in enumerate(buckets):
            while idx_ptrs[bi] < len(b):
                cand = b[idx_ptrs[bi]]
                idx_ptrs[bi] += 1
                tb = cand["tab"]
                if tab_used[tb] >= tab_caps[tb]:
                    continue
                k = (cand["domain"], cand["cat"])
                if k in seen_key:
                    continue
                seen_key.add(k)
                items.append(cand)
                tab_used[tb] += 1
                progressed = True
                break
            if len(items) >= CAP_TOTAL:
                break
        if not progressed:
            break

    sponsors = _load_sponsors(cfg, data_dir, verif_map, today_cst)

    # Deterministic content hash (changes ONLY when feed items or sponsors change -> accurate unread dot)
    ver_blob = json.dumps({"items": items, "sponsors": sponsors}, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    version = hashlib.sha1(ver_blob.encode("utf-8")).hexdigest()[:8] if (items or sponsors) else ""
    counts = {
        "all": len(items),
        "charity": tab_used["charity"],
        "free": tab_used["free"],
        "promo": tab_used["promo"],
    }
    return {
        "schema_version": 2,
        "generated_at": now.replace(microsecond=0).isoformat(),
        "updated_cst": now.astimezone(CST).strftime("%Y-%m-%d %H:%M"),
        "version": version,
        "counts": counts,
        "items": items,
        "sponsors": sponsors,
    }


def _preview_line(it: dict[str, Any]) -> str:
    """Concise single-line preview without repeating station name."""
    cat = str(it.get("cat") or "")
    name = str(it.get("name") or "")
    title = str(it.get("title") or "")
    summary = str(it.get("summary") or "")
    if cat == "promo":
        if title and (not name or not title.startswith(name)):
            return title
        return summary or title
    return summary or title


def render_home_activity_strip(deals_doc: dict[str, Any] | None, cfg: dict[str, Any] | None = None) -> str:
    """Render compact 2-column homepage activity + sponsor/ad-rental strip (zero <h2> inside)."""
    doc = deals_doc if isinstance(deals_doc, dict) else {}
    counts = doc.get("counts") if isinstance(doc.get("counts"), dict) else {}
    items = doc.get("items") if isinstance(doc.get("items"), list) else []
    sponsors = doc.get("sponsors") if isinstance(doc.get("sponsors"), list) else []

    n_all = int(counts.get("all") or len(items))
    n_ch = int(counts.get("charity") or 0)
    n_fr = int(counts.get("free") or 0)
    n_pr = int(counts.get("promo") or 0)

    # Pick 3 crisp preview rows: 1 top charity + 1 top free + 1 top promo, fallback to next available
    picks: list[dict[str, Any]] = []
    used_ids: set[str] = set()
    for target_tab in ("charity", "free", "promo"):
        for it in items:
            if isinstance(it, dict) and it.get("tab") == target_tab and str(it.get("id") or "") not in used_ids:
                picks.append(it)
                used_ids.add(str(it.get("id") or ""))
                break
    for it in items:
        if len(picks) >= 3:
            break
        if isinstance(it, dict) and str(it.get("id") or "") not in used_ids:
            picks.append(it)
            used_ids.add(str(it.get("id") or ""))

    if picks:
        rows_html = []
        for it in picks:
            href = str(it.get("href") or "/trial/")
            if not href.startswith("/site/"):
                href = "/trial/"
            cat_cls = re.sub(r"[^a-z]", "", str(it.get("cat") or "promo")) or "promo"
            grade = re.sub(r"[^A-Z]", "", str(it.get("grade") or "B")) or "B"
            rows_html.append(
                f'<a class="act-row" href="{_e(href)}">'
                f'<span class="deal-tag c-{cat_cls}">{_e(it.get("tag") or "情报")}</span>'
                f'<b class="act-nm">{_e(it.get("name") or it.get("domain") or "")}</b>'
                f'<span class="gr gr-{grade}">{grade}</span>'
                f'<span class="act-sum">{_e(_preview_line(it))}</span>'
                f'<time class="act-dt">{_e(str(it.get("date") or "")[:10])}</time>'
                '</a>'
            )
        body_html = f'<div class="act-rows">{"".join(rows_html)}</div>'
    else:
        body_html = (
            '<div class="act-empty muted">'
            '暂未采集到近期活动或公益情报，可前往 <a href="/trial/">0 元试水专区</a> 或 <a href="/changes/">调价动态</a> 查看。'
            '</div>'
        )

    left_html = (
        '<div class="act-board">'
        '<div class="act-h">'
        '<div class="act-hl"><span class="act-dot" aria-hidden="true"></span>'
        '<h3 class="act-title">近期活动 · 公益站 · 免费送 Token</h3></div>'
        '<div class="act-pills">'
        f'<button type="button" class="act-pill" data-open-deals="charity">公益站 <b>{n_ch}</b></button>'
        f'<button type="button" class="act-pill" data-open-deals="free">免费送Token <b>{n_fr}</b></button>'
        f'<button type="button" class="act-pill" data-open-deals="promo">近期活动 <b>{n_pr}</b></button>'
        f'<button type="button" class="act-all" data-open-deals="all">打开活动窗 ({n_all}) →</button>'
        '</div>'
        '</div>'
        f'{body_html}'
        '</div>'
    )

    if sponsors:
        sp = sponsors[0]
        href = str(sp.get("href") or "/submit/#sponsor")
        ext = bool(sp.get("external")) or href.startswith("https://")
        rel = ' rel="sponsored nofollow noopener" target="_blank"' if ext else ' rel="sponsored"'
        right_html = (
            '<aside class="ad-slot is-active" aria-label="合作推广位">'
            '<div class="ad-h">'
            f'<span class="ad-lbl is-sp">{_e(sp.get("tag") or "赞助")}</span>'
            '<span class="ad-note">不影响评分与排序</span>'
            '</div>'
            f'<a class="ad-card" href="{_e(href)}"{rel}>'
            f'<b class="ad-sp-t">{_e(sp.get("title") or "")}</b>'
            + (f'<p class="ad-p">{_e(sp.get("desc") or "")}</p>' if sp.get("desc") else "")
            + '</a>'
            '<div class="ad-foot"><a class="ad-more" href="/submit/#sponsor">合作与投放说明 →</a></div>'
            '</aside>'
        )
    else:
        qq = CMTY.qq_group(cfg)
        qq_btn = CMTY.copy_btn(qq, "btn sm qq-copy") if qq else ""
        right_html = (
            '<aside class="ad-slot" aria-label="广告位招租">'
            '<div class="ad-h">'
            '<h3 class="ad-t">广告位招租 · 虚位以待</h3>'
            '<span class="ad-lbl">广告位</span>'
            '</div>'
            '<p class="ad-p">首页活动窗旁 + 全站消息窗展示；仅接受非造假站，带「赞助」标识，绝不干涉评分与排序。</p>'
            '<div class="ad-acts">'
            '<a class="btn sm" href="/submit/#sponsor">联系投放 →</a>'
            f'{qq_btn}'
            '</div>'
            '</aside>'
        )

    return f'<section class="act-strip" aria-label="近期活动、公益站点与合作推广位">{left_html}{right_html}</section>'
