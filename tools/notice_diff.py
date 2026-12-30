#!/usr/bin/env python3
"""Daily station announcement (notice) diff tracker — stdlib only, zero extra HTTP requests.

Piggybacks on existing public notice harvests (`data/station-contacts.json` and
`data/deep-enrichment.json`) to maintain:
  - `data/notice-state.json`: latest normalized notice SHA-256 & excerpt per domain
  - `data/notice-changes.json`: rolling append-only ledger of real notice updates & new notices
    (capped at 5,000 events, deduplicating pure whitespace / pipe-separator / half-repeat noise)

Usage:
  python tools/notice_diff.py
  python tools/notice_diff.py --seed-from-git 6   # bootstrap historical diffs when state file is absent
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"

CONTACTS_PATH = DATA / "station-contacts.json"
ENRICH_PATH = DATA / "deep-enrichment.json"
STATE_PATH = DATA / "notice-state.json"
CHANGES_PATH = DATA / "notice-changes.json"

MAX_EVENTS = 5000
MIN_NOTICE_LEN = 12
EXCERPT_LIMIT = 240

_WS_RE = re.compile(r"\s+")
_SEP_RE = re.compile(r"[|｜•·—–\-_=~*#<>]{2,}|(?:\s*[|｜]\s*)+")
_SECRET_RE = re.compile(r"\bsk-[A-Za-z0-9_-]{12,}\b")
_NOISE_NUM_RE = re.compile(r"\b\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?\b")

NOTICE_SIGNAL_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("迁移/换域名", re.compile(r"迁移|新域名|新网站|新址|老网站|余额转移|转移过来|换域名|启用新域", re.I)),
    ("停服/跑路风险", re.compile(r"停服|关站|停止运营|清退|暂停服务|倒闭|跑路|停止维护|即将关闭", re.I)),
    ("故障/维护", re.compile(r"维护中|维护通知|修复|故障|波动|上游异常|限流|降级|割接|升级中|暂时不可用", re.I)),
    ("调价/折扣", re.compile(r"调价|涨价|降价|新定价|倍率|优惠|折扣|特惠|充赠|充值比例|返利|让利", re.I)),
    ("上新/扩容", re.compile(r"上新|上线|新增|首发|扩容|新增渠道|支持.*?(?:claude|gpt|gemini|deepseek|glm|qwen|seedance|sora)", re.I)),
    ("封号/合规风控", re.compile(r"封号|违规|不退款|严禁|禁止|合法使用|仅限测试|滥用|破限", re.I)),
)


def clean_display_excerpt(raw: Any, limit: int = EXCERPT_LIMIT) -> str:
    if not isinstance(raw, str):
        return ""
    s = _SECRET_RE.sub("[redacted]", raw)
    s = _WS_RE.sub(" ", s).strip()
    # Collapse exact duplicated "A | A" excerpts occasionally emitted by multi-endpoint concat
    if " | " in s:
        parts = [p.strip() for p in s.split(" | ") if p.strip()]
        deduped: list[str] = []
        seen: set[str] = set()
        for p in parts:
            key = p[:80]
            if key not in seen:
                seen.add(key)
                deduped.append(p)
        s = " | ".join(deduped)
    return s[:limit]


def canonical_fingerprint_text(text: str) -> str:
    """Normalize away punctuation/pipe/whitespace jitter so only meaningful text edits trigger diffs."""
    s = clean_display_excerpt(text, limit=400)
    s = _SEP_RE.sub(" ", s)
    s = _WS_RE.sub(" ", s).strip().lower()
    return s


def notice_hash(text: str) -> str:
    canon = canonical_fingerprint_text(text)
    if len(canon) < MIN_NOTICE_LEN:
        return ""
    return hashlib.sha256(canon.encode("utf-8")).hexdigest()[:16]


def _char_bigrams(s: str) -> set[str]:
    compact = s.replace(" ", "")
    if len(compact) < 2:
        return {compact} if compact else set()
    return {compact[i : i + 2] for i in range(len(compact) - 1)}


def is_substantive_change(old_text: str, new_text: str) -> bool:
    """Reject trivial formatting, pipe-reordering, or truncation-only diffs."""
    a = canonical_fingerprint_text(old_text)
    b = canonical_fingerprint_text(new_text)
    if not b or len(b) < MIN_NOTICE_LEN:
        return False
    if a == b:
        return False
    # Ignore pure prefix truncation or pure separator reflow where one contains most of the other
    if a and (a in b or b in a):
        shorter, longer = (a, b) if len(a) <= len(b) else (b, a)
        if len(shorter) >= 30 and len(shorter) / max(len(longer), 1) >= 0.72:
            return False
    # Ignore high-overlap formatting / reordering jitter (char-bigram Jaccard >= 0.78)
    ba, bb = _char_bigrams(a), _char_bigrams(b)
    if ba and bb:
        jaccard = len(ba & bb) / max(len(ba | bb), 1)
        if jaccard >= 0.78:
            return False
    # Ignore pure timestamp-only updates
    if _NOISE_NUM_RE.sub("", a).strip() == _NOISE_NUM_RE.sub("", b).strip():
        return False
    return True


def classify_notice_tags(text: str) -> list[str]:
    if not text:
        return []
    return [label for label, pat in NOTICE_SIGNAL_PATTERNS if pat.search(text)]


def extract_notices_from_docs(
    contacts_doc: dict[str, Any] | None,
    enrich_doc: dict[str, Any] | None,
    fallback_at: str,
) -> dict[str, dict[str, str]]:
    """Merge notice excerpts from contacts + deep-enrichment into {domain: {text, observed_at, source}}."""
    out: dict[str, dict[str, str]] = {}

    if isinstance(enrich_doc, dict):
        items = enrich_doc.get("stations", enrich_doc)
        if isinstance(items, dict):
            for dom, rec in items.items():
                if not isinstance(rec, dict):
                    continue
                txt = clean_display_excerpt(rec.get("notice_excerpt"))
                if len(canonical_fingerprint_text(txt)) < MIN_NOTICE_LEN:
                    continue
                obs = str(rec.get("enriched_at") or fallback_at)
                out[dom] = {"text": txt, "at": obs, "src": "deep_enrichment"}

    if isinstance(contacts_doc, dict):
        items = contacts_doc.get("stations", contacts_doc)
        doc_at = str(contacts_doc.get("updated_at") or fallback_at)
        if isinstance(items, dict):
            for dom, rec in items.items():
                if not isinstance(rec, dict):
                    continue
                txt = clean_display_excerpt(rec.get("notice_excerpt"))
                if len(canonical_fingerprint_text(txt)) < MIN_NOTICE_LEN:
                    continue
                obs = str(rec.get("last_seen") or doc_at)
                prev = out.get(dom)
                # Prefer newer observation; on tie, prefer longer/richer text
                if prev is None or obs > prev["at"] or (obs == prev["at"] and len(txt) > len(prev["text"])):
                    out[dom] = {"text": txt, "at": obs, "src": "station_contacts"}

    return out


def apply_snapshot_diff(
    state: dict[str, dict[str, Any]],
    events: list[dict[str, Any]],
    current: dict[str, dict[str, str]],
    run_at: str,
    record_initial_new: bool = False,
) -> tuple[int, int]:
    """Compare `current` notices against `state`, updating both in place. Returns (updated_cnt, new_cnt)."""
    updated_cnt = 0
    new_cnt = 0
    is_cold_start = len(state) == 0

    for dom, info in current.items():
        txt = info["text"]
        sha = notice_hash(txt)
        if not sha:
            continue
        obs_at = info["at"] or run_at
        tags = classify_notice_tags(txt)
        prev = state.get(dom)

        if prev is None:
            state[dom] = {
                "sha": sha,
                "excerpt": txt,
                "first_seen": obs_at,
                "updated_at": obs_at,
                "tags": tags,
                "src": info["src"],
            }
            if record_initial_new or not is_cold_start:
                events.append({
                    "run_at": obs_at,
                    "domain": dom,
                    "change_type": "new",
                    "tags": tags,
                    "old_excerpt": None,
                    "new_excerpt": txt,
                    "old_sha": None,
                    "new_sha": sha,
                })
                new_cnt += 1
        else:
            old_sha = str(prev.get("sha") or "")
            old_txt = str(prev.get("excerpt") or "")
            if sha != old_sha and is_substantive_change(old_txt, txt):
                events.append({
                    "run_at": obs_at,
                    "domain": dom,
                    "change_type": "updated",
                    "tags": tags,
                    "old_excerpt": old_txt[:EXCERPT_LIMIT],
                    "new_excerpt": txt,
                    "old_sha": old_sha,
                    "new_sha": sha,
                })
                prev["sha"] = sha
                prev["excerpt"] = txt
                prev["updated_at"] = obs_at
                prev["tags"] = tags
                prev["src"] = info["src"]
                updated_cnt += 1
            else:
                # Refresh tags/metadata silently if unchanged substantively
                prev["tags"] = tags

    return updated_cnt, new_cnt


def _load_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _git_show_json(commit: str, rel_path: str) -> dict[str, Any] | None:
    try:
        raw = subprocess.check_output(
            ["git", "-C", str(ROOT), "show", f"{commit}:{rel_path}"],
            stderr=subprocess.DEVNULL,
        )
        return json.loads(raw.decode("utf-8"))
    except Exception:
        return None


def seed_from_git(max_commits: int) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]]]:
    """Replay up to `max_commits` chronological git revisions of contacts/enrichment to seed genuine diffs."""
    state: dict[str, dict[str, Any]] = {}
    events: list[dict[str, Any]] = []
    try:
        lines = subprocess.check_output(
            [
                "git", "-C", str(ROOT), "log", f"-n{max_commits}",
                "--format=%H %cI", "--", "data/station-contacts.json", "data/deep-enrichment.json",
            ],
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip().splitlines()
    except Exception:
        return state, events

    # Chronological order (oldest -> newest)
    revs = list(reversed([ln.split(" ", 1) for ln in lines if " " in ln]))
    for idx, (sha, dt) in enumerate(revs):
        c_doc = _git_show_json(sha, "data/station-contacts.json")
        e_doc = _git_show_json(sha, "data/deep-enrichment.json")
        cur = extract_notices_from_docs(c_doc, e_doc, fallback_at=dt)
        if not cur:
            continue
        upd, nw = apply_snapshot_diff(state, events, cur, run_at=dt, record_initial_new=False)
        print(f"  [seed {idx + 1}/{len(revs)}] {sha[:7]} ({dt[:10]}) notices={len(cur)} upd={upd} new={nw}")

    return state, events


def main() -> int:
    ap = argparse.ArgumentParser(description="Track daily station notice updates into data/notice-changes.json")
    ap.add_argument(
        "--seed-from-git",
        type=int,
        default=0,
        help="When data/notice-state.json does not exist, replay up to N git commits first",
    )
    args = ap.parse_args()

    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    state_doc = _load_json(STATE_PATH, None)
    changes_doc = _load_json(CHANGES_PATH, None)

    if state_doc is None and args.seed_from_git > 0:
        print(f"[notice-diff] seeding baseline from up to {args.seed_from_git} git revisions...")
        state, events = seed_from_git(args.seed_from_git)
    else:
        state = state_doc.get("stations", {}) if isinstance(state_doc, dict) else {}
        events = changes_doc.get("events", []) if isinstance(changes_doc, dict) else []

    contacts_doc = _load_json(CONTACTS_PATH, None)
    enrich_doc = _load_json(ENRICH_PATH, None)
    current = extract_notices_from_docs(contacts_doc, enrich_doc, fallback_at=now_iso)

    upd, nw = apply_snapshot_diff(state, events, current, run_at=now_iso, record_initial_new=False)

    # Compute daily summary across ALL captured events before capping individual rows
    daily_upd: dict[str, int] = {}
    daily_new: dict[str, int] = {}
    seen_all: set[tuple[str, str, str]] = set()
    all_dedup: list[dict[str, Any]] = []
    # Sort newest first, preferring updated & tagged notices
    events.sort(
        key=lambda e: (
            str(e.get("run_at") or ""),
            1 if e.get("change_type") == "updated" else 0,
            len(e.get("tags") or []),
        ),
        reverse=True,
    )
    for ev in events:
        k = (str(ev.get("domain") or ""), str(ev.get("new_sha") or ""), str(ev.get("change_type") or ""))
        if k in seen_all:
            continue
        seen_all.add(k)
        day = str(ev.get("run_at") or "")[:10]
        if len(day) == 10:
            if ev.get("change_type") == "updated":
                daily_upd[day] = daily_upd.get(day, 0) + 1
            else:
                daily_new[day] = daily_new.get(day, 0) + 1
        all_dedup.append(ev)

    dedup_events = all_dedup[:MAX_EVENTS]
    all_days = sorted(set(daily_upd) | set(daily_new))[-30:]
    daily_summary = [[d, daily_upd.get(d, 0), daily_new.get(d, 0)] for d in all_days]

    STATE_PATH.write_text(
        json.dumps(
            {
                "schema": "notice_state_v1",
                "updated_at": now_iso,
                "station_count": len(state),
                "stations": state,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        ),
        encoding="utf-8",
    )

    CHANGES_PATH.write_text(
        json.dumps(
            {
                "schema": "notice_changes_v1",
                "updated_at": now_iso,
                "event_count": len(dedup_events),
                "updated_count": sum(daily_upd.values()),
                "new_count": sum(daily_new.values()),
                "daily_summary": daily_summary,
                "events": dedup_events,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        ),
        encoding="utf-8",
    )

    print(
        f"[notice-diff] tracked={len(state)} | delta: updated={upd} new={nw} | "
        f"ledger={len(dedup_events)} (updated={sum(1 for e in dedup_events if e.get('change_type') == 'updated')}, "
        f"new={sum(1 for e in dedup_events if e.get('change_type') == 'new')})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
