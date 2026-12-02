"""Site-wide deals, freebies & price-drop feed (`dist/deals-feed.json`) — pure Python stdlib.

Aggregates 4 real, auto-updated signal buckets (promos/announcements, ¥0 free models, daily check-in /
new-user credits, and verified 7-day price drops), strictly excluding `fake`/`downgraded`, failing,
or low-score stations and sanitizing all text through `shots_panel.sanitize_public_text()`.
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

import shots_panel as SHP

CST = timezone(timedelta(hours=8))

PROMO_POS_RE = re.compile(
    r"免费|白嫖|福利|签到|赠送|送额度|特惠|折扣|打折|降价|优惠|活动|抽奖|满赠|限时|公益|首充|"
    r"(?:[一二三四五六七八九半\d.]+\s*折)|bonus|promo|discount|giveaway|top-?up\s*offer",
    re.I,
)
PROMO_NEG_RE = re.compile(
    r"暂停.{0,6}注册|关闭.{0,6}注册|停止注册|停服|下线|维护|故障|涨价|价格上调|风控收紧|封号|违规|跑路",
    re.I,
)
FLAGSHIP_RE = re.compile(
    r"(?:^|/)(?:claude|gpt-|o[134](?:-|$)|deepseek|gemini|kimi|qwen|glm-|grok)",
    re.I,
)

CAP_PROMO = 18
CAP_FREE = 20
CAP_CHECKIN = 16
CAP_DROP = 16
CAP_TOTAL = 60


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


def is_promo_text(title: str, summary: str) -> bool:
    """True when text signals a positive promo/activity/freebie and contains zero negative-intent terms."""
    combined = f"{title} {summary}".strip()
    if not combined:
        return False
    if PROMO_NEG_RE.search(combined):
        return False
    return bool(PROMO_POS_RE.search(combined))


def _load_curated(data_dir: Path | None) -> list[dict[str, Any]]:
    if data_dir is None:
        return []
    p = data_dir / "curated-deals.json"
    if not p.is_file():
        return []
    try:
        obj = json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return []
    raw = obj.get("items") if isinstance(obj, dict) else obj
    return [x for x in raw if isinstance(x, dict)] if isinstance(raw, list) else []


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


def build_deals_feed(
    stations: dict[str, dict[str, Any]],
    by_station: dict[str, list[Any]],
    changes: list[dict[str, Any]] | None = None,
    *,
    verif_map: dict[str, dict[str, Any]] | None = None,
    shots_manifest: dict[str, Any] | None = None,
    now: datetime | None = None,
    data_dir: Path | None = None,
) -> dict[str, Any]:
    """Build compact, anti-spoof, sanitized `deals-feed.json` payload across 4 signal buckets."""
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

    # 2. Bucket A: Promos / Activities / Notices (up to 18, deduped per domain)
    promo_cands: list[tuple[tuple, dict[str, Any]]] = []
    promo_seen: set[str] = set()

    # 2a. Optional curated deals (highest priority, still anti-spoof gated)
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
            cat="promo", tab="promo", tag="站内活动", dom=dom, st=eligible[dom],
            verified=ver, date_s=dt_s, title=t_raw, summary=s_raw,
        )
        promo_seen.add(dom)
        promo_cands.append(((0, 0 if ver else 1, -sc_val, dom), item))

    # 2b. Announcements & notices from shots_manifest + station status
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
                cat="promo", tab="promo", tag="站内活动", dom=dom, st=st,
                verified=ver, date_s=dt_s or today_cst, title=t_raw, summary=e_raw,
            )
            promo_seen.add(dom)
            promo_cands.append(((1, 0 if ver else 1, "" if dt_s else "z", -sc_val, dom), item))

    promo_cands.sort(
        key=lambda pair: (
            pair[0][0],
            pair[0][1],
            -(int(pair[1]["date"].replace("-", "")) if re.match(r"^\d{4}-\d{2}-\d{2}$", pair[1]["date"]) else 0),
            -pair[1]["score"],
            pair[1]["domain"],
        )
    )
    promo_items = [it for _, it in promo_cands[:CAP_PROMO]]

    # 3. Bucket B: Explicit ¥0 Free Models / Free Groups (up to 20)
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
        # Put flagship/recognizable free models first in the preview list
        free_models.sort(key=lambda m: (0 if FLAGSHIP_RE.search(m) else 1, len(m), m))
        name_s = str(st.get("display_name") or dom)
        if free_models:
            shown = "、".join(free_models[:3])
            suffix = " 等" if len(free_models) > 3 else ""
            title = f"{name_s} 含 {len(free_models)} 款 ¥0 免费模型"
            summary = f"含 {len(free_models)} 款 ¥0 免费模型：{shown}{suffix}"
        else:
            shown_g = "、".join(zero_grps[:2])
            title = f"{name_s} 开放 0 倍率免费分组"
            summary = f"开放 0 倍率可选分组：{shown_g}（具体可用模型与额度以站内实时页为准）"
        sc_val, _ = _score_val(st)
        ver = dom in verified_doms
        fetched = st.get("fetched_at")
        dt_s = fetched.astimezone(CST).strftime("%Y-%m-%d") if isinstance(fetched, datetime) else today_cst
        item = _make_item(
            cat="free", tab="free", tag="免费模型", dom=dom, st=st,
            verified=ver, date_s=dt_s, title=title, summary=summary,
        )
        free_cands.append(((0 if ver else 1, -sc_val, -min(len(free_models), 12), dom), item))

    free_cands.sort(key=lambda pair: pair[0])
    free_items = [it for _, it in free_cands[:CAP_FREE]]

    # 4. Bucket C: Daily Check-in / New-User Credits (up to 16, grouped under UI tab `free`)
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
        if has_ck:
            bits.append("支持每日签到领额度")
        if has_gift:
            if isinstance(gift_usd, (int, float)) and gift_usd > 0:
                bits.append(f"新用户赠送 ${gift_usd:g} 试用额度")
            else:
                bits.append("新用户赠送试用额度")
        no_mail = st.get("email_verification") is False
        if no_mail:
            bits.append("免邮箱秒注册")
        if st.get("web_playground"):
            bits.append("支持网页直聊")
        name_s = str(st.get("display_name") or dom)
        if has_ck and has_gift:
            title = f"{name_s} 支持每日签到 + 新人赠额度"
        elif has_ck:
            title = f"{name_s} 支持每日签到领额度"
        else:
            title = f"{name_s} 新用户赠送试用额度"
        sc_val, _ = _score_val(st)
        ver = dom in verified_doms
        fetched = st.get("fetched_at")
        dt_s = fetched.astimezone(CST).strftime("%Y-%m-%d") if isinstance(fetched, datetime) else today_cst
        item = _make_item(
            cat="checkin", tab="free", tag="签到白嫖", dom=dom, st=st,
            verified=ver, date_s=dt_s, title=title, summary=" · ".join(bits),
        )
        checkin_cands.append(((0 if ver else 1, 0 if (has_ck and has_gift) else 1, 0 if no_mail else 1, -sc_val, dom), item))

    checkin_cands.sort(key=lambda pair: pair[0])
    checkin_items = [it for _, it in checkin_cands[:CAP_CHECKIN]]

    # 5. Bucket D: Verified 7-Day Real Price Drops (up to 16, 20% <= drop <= 95%)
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
            cat="drop", tab="drop", tag="近期降价", dom=dom, st=st,
            verified=ver, date_s=dt_s,
            title=f"{name_s} · {model} 降价 {pct_i}%",
            summary=f"{model} 降价 {pct_i}%（{_fmt_cny(old_px)} → {_fmt_cny(new_px)} / 1M）",
        )
        rank = (0 if is_flag else 1, 0 if ver else 1, -sc_val, -drop_pct, dom)
        prev = best_drop_by_dom.get(dom)
        if prev is None or rank < prev[0]:
            best_drop_by_dom[dom] = (rank, item)

    drop_items = [it for _, it in sorted(best_drop_by_dom.values(), key=lambda pair: pair[0])[:CAP_DROP]]

    # 6. Merge into a balanced, deduplicated feed (capped at CAP_TOTAL ~60)
    buckets = [promo_items, free_items, drop_items, checkin_items]
    items: list[dict[str, Any]] = []
    seen_key: set[tuple[str, str]] = set()
    idx_ptrs = [0, 0, 0, 0]
    while len(items) < CAP_TOTAL:
        progressed = False
        for bi, b in enumerate(buckets):
            while idx_ptrs[bi] < len(b):
                cand = b[idx_ptrs[bi]]
                idx_ptrs[bi] += 1
                k = (cand["domain"], cand["cat"])
                if k in seen_key:
                    continue
                seen_key.add(k)
                items.append(cand)
                progressed = True
                break
            if len(items) >= CAP_TOTAL:
                break
        if not progressed:
            break

    # Deterministic content hash (changes ONLY when feed items actually change -> accurate unread dot)
    ver_blob = json.dumps(items, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    version = hashlib.sha1(ver_blob.encode("utf-8")).hexdigest()[:8] if items else ""
    counts = {
        "all": len(items),
        "free": sum(1 for x in items if x["tab"] == "free"),
        "promo": sum(1 for x in items if x["tab"] == "promo"),
        "drop": sum(1 for x in items if x["tab"] == "drop"),
    }
    return {
        "schema_version": 1,
        "generated_at": now.replace(microsecond=0).isoformat(),
        "updated_cst": now.astimezone(CST).strftime("%Y-%m-%d %H:%M"),
        "version": version,
        "counts": counts,
        "items": items,
    }
