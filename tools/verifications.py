"""Decoupled Verification & External Attestation Ledger (Domain 3).

Separates authenticity / truth verification evidence completely from station directory discovery
(Domain 1) and pricing scraping (Domain 2):
- `data/verifications/events.jsonl`: append-only, immutable evidence log (both `self_probe` and
  `external_attestation` records, deduplicated by deterministic `event_id`).
- `data/verifications/latest.json`: deterministic latest-wins view per domain & per (domain, model),
  preserving full source provenance (self vs external) and detecting verdict flips over time.

Usage:
  py -3.12 tools/verifications.py sync-external          # read-only sync of public HvoyAI & RouterHubs proofs
  py -3.12 tools/verifications.py import-probes          # bridge data/probes.json self-probes into the ledger
  py -3.12 tools/verifications.py record --domain a.com --verdict fake --source-name manual --summary "..."
  py -3.12 tools/verifications.py reduce                 # rebuild latest.json from events.jsonl
"""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import sys
import urllib.parse
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"
VERIF_DIR = DATA / "verifications"
EVENTS_FILE = VERIF_DIR / "events.jsonl"
LATEST_FILE = VERIF_DIR / "latest.json"

if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))
import pricing as P  # noqa: E402
import refresh as R  # noqa: E402

VALID_VERDICTS = ("authentic", "verified_live", "suspect", "downgraded", "fake")
VALID_SOURCE_TYPES = ("self_probe", "external_attestation", "user_receipt")
SOURCE_PRIORITY = {"self_probe": 3, "external_attestation": 2, "user_receipt": 1}

VERDICT_META: dict[str, tuple[str, str]] = {
    "authentic": ("验真通过", "ok"),
    "verified_live": ("实测可用", "ok"),
    "suspect": ("存在疑点", "warn"),
    "downgraded": ("疑似降智/缩水", "danger"),
    "fake": ("核实造假/异常", "danger"),
}

SOURCE_LABELS: dict[str, str] = {
    "agentied": "本站探针实测",
    "hvoyai": "HvoyAI 禾维实测榜",
    "routerhubs": "RouterHubs 监测",
    "veridrop": "Veridrop 检测",
    "aiapipk": "AIAPIPK 评测",
    "tokenscanai": "TokenAPI Scan 红黑榜",
    "relaypulse": "RelayPulse 真Token拨测",
    "chunduai": "纯度AI 验真榜",
    "aisuce": "Ai速测 评测榜",
    "apijiance": "绿光API检测",
    "welfare_hub": "公益站自动巡检",
    "helpaio": "HelpAIO 实测",
    "manual": "人工复核",
}


_VALID_TLD_RE = re.compile(r"^(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$")
_VALID_HOST_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")


def _is_valid_host(dom: str) -> bool:
    if not dom or "." not in dom or any(c in dom for c in (" ", "?", "#", "/", "\\")):
        return False
    parts = dom.split(".")
    if len(parts) < 2 or not _VALID_TLD_RE.match(parts[-1]):
        return False
    return all(bool(_VALID_HOST_LABEL_RE.match(p)) for p in parts)


def norm_domain(raw: str) -> str:
    return R.norm_domain(raw or "")


def norm_iso(ts: str | None) -> str:
    s = (ts or "").strip()
    if not s:
        return R.now_iso()
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).replace(microsecond=0).isoformat()
    except ValueError:
        return R.now_iso()


def make_event(
    *,
    domain: str,
    verdict: str,
    source_type: str,
    source_name: str,
    verified_at: str | None = None,
    model: str = "",
    group: str = "",
    tier: str = "",
    summary: str = "",
    metrics: dict[str, Any] | None = None,
    proof_url: str = "",
) -> dict[str, Any]:
    dom = norm_domain(domain)
    if not dom:
        raise ValueError("domain is required")
    v = verdict.strip().lower()
    if v not in VALID_VERDICTS:
        raise ValueError(f"invalid verdict {verdict!r}; expected one of {VALID_VERDICTS}")
    st = source_type.strip().lower()
    if st not in VALID_SOURCE_TYPES:
        raise ValueError(f"invalid source_type {source_type!r}; expected one of {VALID_SOURCE_TYPES}")
    sn = source_name.strip().lower() or "unknown"
    ts = norm_iso(verified_at)
    canon_m = P.canonical_model(model) if model else ""
    key = f"{dom}|{canon_m}|{group.strip()}|{st}|{sn}|{ts}|{v}"
    eid = hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]
    return {
        "event_id": eid,
        "domain": dom,
        "model": canon_m,
        "group": group.strip(),
        "verdict": v,
        "source_type": st,
        "source_name": sn,
        "verified_at": ts,
        "tier": tier.strip()[:32],
        "summary": summary.strip()[:220],
        "metrics": {k: val for k, val in (metrics or {}).items() if val is not None},
        "proof_url": proof_url.strip()[:240],
    }


def load_events(path: Path | None = None) -> list[dict[str, Any]]:
    p = path or EVENTS_FILE
    if not p.exists():
        return []
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for line in p.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        eid = ev.get("event_id")
        if not isinstance(ev, dict) or not eid or eid in seen or not ev.get("domain"):
            continue
        seen.add(eid)
        out.append(ev)
    return out


def append_events(new_events: list[dict[str, Any]], path: Path | None = None) -> int:
    """Append deduplicated events to events.jsonl and backfill newly extracted metrics on unchanged event_ids."""
    p = path or EVENTS_FILE
    p.parent.mkdir(parents=True, exist_ok=True)
    existing = load_events(p)
    by_id = {ev["event_id"]: ev for ev in existing}
    to_add: list[dict[str, Any]] = []
    enriched = False
    for ev in new_events:
        eid = ev.get("event_id")
        if not eid:
            continue
        if eid not in by_id:
            by_id[eid] = ev
            to_add.append(ev)
        else:
            cur = by_id[eid]
            cur_m = cur.get("metrics") if isinstance(cur.get("metrics"), dict) else {}
            new_m = ev.get("metrics") if isinstance(ev.get("metrics"), dict) else {}
            changed = False
            for k, val in new_m.items():
                if val is not None and (k not in cur_m or cur_m.get(k) is None or (k in ("canvas_6h", "canvas_12") and cur_m.get(k) != val)):
                    cur_m[k] = val
                    changed = True
            if changed:
                cur["metrics"] = cur_m
                if ev.get("summary") and len(str(ev["summary"])) > len(str(cur.get("summary") or "")):
                    cur["summary"] = ev["summary"]
                enriched = True
    if enriched:
        all_evs = existing + to_add
        p.write_text(
            "".join(json.dumps(ev, ensure_ascii=False, separators=(",", ":")) + "\n" for ev in all_evs),
            encoding="utf-8",
        )
    elif to_add:
        with p.open("a", encoding="utf-8") as fh:
            for ev in to_add:
                fh.write(json.dumps(ev, ensure_ascii=False, separators=(",", ":")) + "\n")
    return len(to_add)


def _rank_newest(ev: dict[str, Any]) -> tuple[str, int, str]:
    """Latest-wins ordering: newer verified_at ALWAYS wins; tie-break by source trust priority."""
    return (
        str(ev.get("verified_at") or ""),
        SOURCE_PRIORITY.get(str(ev.get("source_type") or ""), 0),
        str(ev.get("event_id") or ""),
    )


def reduce_ledger(events: list[dict[str, Any]]) -> dict[str, Any]:
    """Build deterministic latest-wins per-domain and per-(domain, model) snapshot from event history."""
    by_dom: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for ev in events:
        d = norm_domain(str(ev.get("domain") or ""))
        if d and _is_valid_host(d):
            if ev.get("source_name") == "aisuce" and str(ev.get("model") or "").strip() == "查看":
                continue
            by_dom[d].append(ev)

    stations_out: dict[str, dict[str, Any]] = {}
    verdict_counts: dict[str, int] = defaultdict(int)
    source_counts: dict[str, int] = defaultdict(int)

    for dom, evs in sorted(by_dom.items()):
        # Sort newest first
        ordered = sorted(evs, key=_rank_newest, reverse=True)
        # Latest per source, model and group. Keep unknown groups isolated.
        by_src_model: dict[tuple[str, str, str, str], dict[str, Any]] = {}
        for ev in ordered:
            k = (ev["source_type"], ev["source_name"], ev.get("model") or "", ev.get("group") or "")
            if k not in by_src_model:
                by_src_model[k] = ev

        # Latest per source_name (domain-level summary per source)
        by_source: dict[str, dict[str, Any]] = {}
        for ev in ordered:
            sn = ev["source_name"]
            if sn not in by_source:
                by_source[sn] = ev

        # Legacy model-only summary. Group-specific evidence is retained below.
        by_model: dict[str, dict[str, Any]] = {}
        for ev in ordered:
            m = ev.get("model") or ""
            if m:
                if m not in by_model:
                    by_model[m] = ev

        latest_self = next((ev for ev in ordered if ev["source_type"] == "self_probe"), None)
        latest_ext = [ev for ev in by_source.values() if ev["source_type"] == "external_attestation"]
        latest_ext.sort(key=_rank_newest, reverse=True)

        # Current active records, including unscoped legacy evidence.
        group_models: dict[str, dict[str, Any]] = {}
        for ev in ordered:
            group_models.setdefault(ev.get("group") or "", {}).setdefault(ev.get("model") or "", ev)
        active_records = [ev for models in group_models.values() for ev in models.values()]
        bad_sev = {"fake": 3, "downgraded": 2, "suspect": 1}
        active_bad = sorted(
            [ev for ev in active_records if ev["verdict"] in bad_sev],
            key=lambda ev: (bad_sev[ev["verdict"]], _rank_newest(ev)),
            reverse=True,
        )
        # Only a newer observation in the same group/model can clear an active flag.
        if active_bad:
            latest_overall = active_bad[0]
        else:
            latest_overall = ordered[0]

        # Detect whether domain verdict ever changed across historical records (e.g. authentic -> fake)
        distinct_verdicts = []
        for ev in reversed(ordered):
            if not distinct_verdicts or distinct_verdicts[-1] != ev["verdict"]:
                distinct_verdicts.append(ev["verdict"])
        verdict_flipped = len(distinct_verdicts) > 1

        # Surface whether any active latest-wins record flags suspect/downgraded/fake
        active_verdicts = {ev["verdict"] for ev in active_records}
        has_active_flag = bool(active_verdicts & {"fake", "downgraded", "suspect"})

        verdict_counts[latest_overall["verdict"]] += 1
        for sn in by_source:
            source_counts[sn] += 1

        # Per-model verdict history (oldest -> newest, up to 12 squares per model) for visual heatmap timelines
        model_hist: dict[str, list[list[Any]]] = defaultdict(list)
        for ev in reversed(ordered):
            mk = ev.get("model") or ""
            if not mk:
                continue
            met = ev.get("metrics") or {}
            model_hist[mk].append([
                ev["verdict"],
                str(ev.get("verified_at") or "")[:10],
                ev["source_name"],
                met.get("ttft_ms") or met.get("latency_ms"),
                met.get("tps"),
            ])
        recent_events: list[dict[str, Any]] = []
        seen_recent: set[tuple[str, ...]] = set()
        for ev in ordered:
            rk = (ev["source_name"], ev.get("group") or "", ev.get("model") or "", str(ev.get("verified_at") or "")[:16], ev["verdict"])
            if rk in seen_recent:
                continue
            seen_recent.add(rk)
            met = ev.get("metrics") or {}
            recent_events.append({
                "group": ev.get("group") or "",
                "model": ev.get("model") or "",
                "verdict": ev["verdict"],
                "source_type": ev["source_type"],
                "source_name": ev["source_name"],
                "verified_at": ev["verified_at"],
                "summary": (ev.get("summary") or "")[:180],
                "proof_url": ev.get("proof_url") or "",
                "ttft_ms": met.get("ttft_ms") if met.get("ttft_ms") is not None else met.get("latency_ms"),
                "tps": met.get("tps"),
                "uptime_24h": met.get("uptime_24h") if met.get("uptime_24h") is not None else met.get("uptime_7d"),
                "cache_hit_rate": met.get("cache_hit_rate"),
            })
            if len(recent_events) >= 8:
                break

        stations_out[dom] = {
            "domain": dom,
            "verdict": latest_overall["verdict"],
            "verified_at": latest_overall["verified_at"],
            "source_type": latest_overall["source_type"],
            "source_name": latest_overall["source_name"],
            "summary": latest_overall.get("summary") or "",
            "proof_url": latest_overall.get("proof_url") or "",
            "has_self_probe": latest_self is not None,
            "latest_self": latest_self,
            "group_models": group_models,
            "self_routes": [ev for ev in by_src_model.values() if ev["source_type"] == "self_probe"],
            "latest_external": latest_ext[:6],
            "models": {
                m: {
                    "group": ev.get("group") or "",
                    "verdict": ev["verdict"],
                    "source_type": ev["source_type"],
                    "source_name": ev["source_name"],
                    "verified_at": ev["verified_at"],
                    "summary": ev.get("summary") or "",
                    "proof_url": ev.get("proof_url") or "",
                    "metrics": ev.get("metrics") or {},
                    "history": model_hist.get(m, [])[-12:],
                }
                for m, ev in sorted(by_model.items())[:20]
            },
            "recent_events": recent_events,
            "history_count": len(ordered),
            "verdict_flipped": verdict_flipped,
            "verdict_timeline": distinct_verdicts[-6:],
            "has_active_flag": has_active_flag,
        }

    return {
        "schema_version": 1,
        "reduced_at": R.now_iso(),
        "total_events": len(events),
        "verified_stations": len(stations_out),
        "verdict_counts": dict(sorted(verdict_counts.items())),
        "source_station_counts": dict(sorted(source_counts.items())),
        "stations": stations_out,
    }


def save_latest(doc: dict[str, Any], path: Path | None = None) -> None:
    p = path or LATEST_FILE
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(doc, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")


def load_latest(data_dir: Path | None = None) -> dict[str, dict[str, Any]]:
    """Read-only consumer helper for tools/build.py: returns {domain: latest_verification_record}."""
    p = (data_dir or DATA) / "verifications" / "latest.json"
    if not p.exists():
        return {}
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
        st = doc.get("stations") if isinstance(doc, dict) else None
        return st if isinstance(st, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


# ---------------------------------------------------------------- external parsers (read-only)
def _parse_hvoyai_channel_stats(doc: dict[str, Any], model_id: str, tab: str, probe_mode: str, updated_at: str) -> list[dict[str, Any]]:
    """Parse modern HvoyAI embedded JSON `channelStats.models` payload (2026-12+ layout)."""
    models_map = (doc.get("channelStats") or {}).get("models")
    if not isinstance(models_map, dict) or not models_map:
        return []
    rows = models_map.get(model_id)
    if not isinstance(rows, list):
        # Fallback: single-model tab page may key by canonical/lower variant
        low_target = model_id.strip().lower()
        for k, v in models_map.items():
            if isinstance(v, list) and (str(k).strip().lower() == low_target or len(models_map) == 1):
                rows = v
                if not model_id:
                    model_id = str(k)
                break
    if not isinstance(rows, list):
        return []
    out: list[dict[str, Any]] = []
    seen_key: set[tuple[str, str]] = set()
    proof_url = f"https://www.hvoyai.com/leaderboard/{tab}/"
    doc_ts = str(doc.get("updatedAt") or updated_at or R.now_iso())
    for row in rows:
        if not isinstance(row, dict):
            continue
        dom = norm_domain(str(row.get("siteDomain") or row.get("siteUrl") or ""))
        if not _is_valid_host(dom):
            continue
        grp = str(row.get("channel") or row.get("displayName") or "").strip()
        key = (dom, grp)
        if key in seen_key:
            continue
        seen_key.add(key)
        row_mode = str(row.get("probeMode") or probe_mode or "liveness").strip().lower()
        pass_raw = _fin_num(row.get("passRate"))
        online_raw = _fin_num(row.get("onlineRate"))
        # In full probe mode prefer passRate when available; otherwise onlineRate
        primary_pct = pass_raw if (row_mode == "full" and pass_raw is not None) else (online_raw if online_raw is not None else pass_raw)
        samples_raw = _fin_num(row.get("sampleCount"))
        samples = int(round(samples_raw)) if samples_raw is not None else 0
        if primary_pct is None or samples < 1:
            continue
        rate = max(0.0, min(1.0, primary_pct / 100.0))
        lat_s = _fin_num(row.get("avgLatencyS"))
        lat_ms = int(round(lat_s * 1000)) if lat_s is not None and lat_s >= 0 else None
        rank_raw = _fin_num(row.get("rankAppliedRank"))
        rank = int(round(rank_raw)) if rank_raw is not None else None
        row_ts = str(row.get("lastProbedAt") or row.get("dataUpdatedAt") or doc_ts)
        row_model = str(row.get("modelKey") or model_id or "").strip()
        if rate >= 0.90:
            verdict = "authentic" if row_mode == "full" else "verified_live"
        elif rate >= 0.70:
            verdict = "suspect"
        else:
            verdict = "downgraded"
        mode_lbl = "满血实测" if row_mode == "full" else "可用性实测"
        lat_txt = f"，延迟 {lat_ms / 1000:.1f}s" if lat_ms is not None else ""
        grp_txt = f" / {grp}" if grp else ""
        summary = f"HvoyAI {mode_lbl}（{row_model}{grp_txt}）：通过/在线率 {rate:.0%}（{samples} 次样本{lat_txt}）"
        metrics: dict[str, Any] = {
            "pass_rate": round(rate, 4),
            "samples": samples,
            "latency_ms": lat_ms,
            "rank": rank,
        }
        if online_raw is not None:
            metrics["uptime_24h"] = round(max(0.0, min(100.0, online_raw)), 2)
        out.append(make_event(
            domain=dom,
            model=row_model,
            group=grp,
            verdict=verdict,
            source_type="external_attestation",
            source_name="hvoyai",
            verified_at=row_ts,
            tier=f"external_{row_mode or 'liveness'}",
            summary=summary,
            metrics=metrics,
            proof_url=proof_url,
        ))
    return out


def parse_hvoyai_tab_html(page_html: str, model_id: str, tab: str, probe_mode: str, updated_at: str) -> list[dict[str, Any]]:
    """Parse one HvoyAI leaderboard tab (embedded channelStats JSON first, legacy HTML table fallback)."""
    for s in re.findall(r"<script[^>]*>(.*?)</script>", page_html, re.S):
        if "channelStats" in s and s.lstrip().startswith("{"):
            try:
                doc = json.loads(s)
            except ValueError:
                continue
            if isinstance(doc, dict):
                parsed = _parse_hvoyai_channel_stats(doc, model_id, tab, probe_mode, updated_at)
                if parsed:
                    return parsed
    m_tb = re.search(r"<tbody>(.*?)</tbody>", page_html, re.S | re.I)
    if not m_tb:
        return []
    out: list[dict[str, Any]] = []
    seen_dom: set[str] = set()
    proof_url = f"https://www.hvoyai.com/leaderboard/{tab}/"
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", m_tb.group(1), re.S | re.I):
        tds = [re.sub(r"\s+", " ", html.unescape(x)).strip() for x in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)]
        if len(tds) < 6:
            continue
        m_span = re.search(r"<span[^>]*>(.*?)</span>", tds[1], re.S | re.I)
        dom = norm_domain(re.sub(r"<[^>]+>", "", m_span.group(1)) if m_span else "")
        if not _is_valid_host(dom) or dom in seen_dom:
            continue
        seen_dom.add(dom)
        rank_m = re.search(r"\d+", re.sub(r"<[^>]+>", "", tds[0]))
        rank = int(rank_m.group(0)) if rank_m else None
        rate_m = re.search(r"(\d+(?:\.\d+)?)\s*%", tds[2])
        rate = float(rate_m.group(1)) / 100.0 if rate_m else None
        lat_m = re.search(r"(\d+(?:\.\d+)?)\s*秒", tds[3])
        lat_ms = int(round(float(lat_m.group(1)) * 1000)) if lat_m else None
        samp_m = re.search(r"\d+", re.sub(r"<[^>]+>", "", tds[5]))
        samples = int(samp_m.group(0)) if samp_m else None
        if rate is None or samples is None or samples < 1:
            continue
        if rate >= 0.90:
            verdict = "authentic" if probe_mode == "full" else "verified_live"
        elif rate >= 0.70:
            verdict = "suspect"
        else:
            verdict = "downgraded"
        mode_lbl = "满血实测" if probe_mode == "full" else "可用性实测"
        lat_txt = f"，延迟 {lat_ms / 1000:.1f}s" if lat_ms is not None else ""
        summary = f"HvoyAI {mode_lbl}（{model_id}）：通过/在线率 {rate:.0%}（{samples} 次样本{lat_txt}）"
        out.append(make_event(
            domain=dom,
            model=model_id,
            verdict=verdict,
            source_type="external_attestation",
            source_name="hvoyai",
            verified_at=updated_at,
            tier=f"external_{probe_mode or 'liveness'}",
            summary=summary,
            metrics={"pass_rate": round(rate, 4), "samples": samples, "latency_ms": lat_ms, "rank": rank},
            proof_url=proof_url,
        ))
    return out


def fetch_hvoyai_attestations(ua: str, timeout: float = 10.0) -> list[dict[str, Any]]:
    """Read-only fetch of HvoyAI public leaderboard tabs (zero login, zero bypass)."""
    code, body, _ = R._get("https://www.hvoyai.com/leaderboard/", ua, timeout)
    if code != 200 or not body:
        return []
    text = body.decode("utf-8", "replace")
    meta = None
    for s in re.findall(r"<script[^>]*>(.*?)</script>", text, re.S):
        if "modelDisplayConfigs" in s and s.lstrip().startswith("{"):
            try:
                meta = json.loads(s)
                break
            except ValueError:
                pass
    if not isinstance(meta, dict):
        return []
    updated_at = str(meta.get("updatedAt") or R.now_iso())
    tabs = [
        (str(m["modelTab"]), str(m.get("modelId") or m.get("modelKey") or ""), str(m.get("probeMode") or "liveness"))
        for m in (meta.get("modelDisplayConfigs") or [])
        if isinstance(m, dict) and m.get("showTab") and not m.get("detectionDisabled") and m.get("modelTab")
    ]
    events: list[dict[str, Any]] = []
    with R.nowait_pool(8) as ex:
        futs = {
            ex.submit(R._get, f"https://www.hvoyai.com/leaderboard/{urllib.parse.quote(tab)}/", ua, timeout): (tab, mid, mode)
            for tab, mid, mode in tabs
        }
        for fut in R.safe_completed(futs, 90.0):
            tab, mid, mode = futs[fut]
            try:
                c, b, _ = fut.result()
            except Exception:  # noqa: BLE001
                continue
            if c == 200 and b:
                events.extend(parse_hvoyai_tab_html(b.decode("utf-8", "replace"), mid, tab, mode, updated_at))
    return events


def _unastro(x: Any) -> Any:
    if isinstance(x, list) and len(x) == 2 and x[0] == 0:
        return _unastro(x[1])
    if isinstance(x, list) and len(x) == 1 and x[0] == 0:
        return None
    if isinstance(x, list) and len(x) == 2 and x[0] == 1:
        return [_unastro(i) for i in x[1]]
    if isinstance(x, dict):
        return {k: _unastro(v) for k, v in x.items()}
    return x


def parse_routerhubs_html(page_html: str, observed_at: str) -> list[dict[str, Any]]:
    """Parse RouterHubs public Astro island relay monitoring snapshot into external_attestation events."""
    events: list[dict[str, Any]] = []
    for raw_prop in re.findall(r'props="([^"]{40,})"', page_html):
        try:
            prop = json.loads(html.unescape(raw_prop))
        except ValueError:
            continue
        if not isinstance(prop, dict) or "relays" not in prop:
            continue
        relays = _unastro(prop["relays"])
        if not isinstance(relays, list):
            continue
        for r in relays:
            if not isinstance(r, dict):
                continue
            dom = norm_domain(str(r.get("domain") or r.get("url") or ""))
            if not dom or "." not in dom:
                continue
            site_st = str(r.get("siteStatus") or "").lower()
            up7d = r.get("uptime7d")
            lat24 = r.get("latency24h")
            if site_st == "suspect":
                verdict = "suspect"
            elif site_st in ("down", "dead", "offline"):
                verdict = "downgraded"
            elif isinstance(up7d, (int, float)) and up7d >= 95.0:
                verdict = "verified_live"
            elif isinstance(up7d, (int, float)) and up7d < 80.0:
                verdict = "suspect"
            else:
                continue
            up_txt = f"7 日在线 {up7d:.1f}%" if isinstance(up7d, (int, float)) else "在线率观测中"
            lat_txt = f"，24h 延迟 {int(lat24)}ms" if isinstance(lat24, (int, float)) else ""
            st_txt = f"，站点状态 {site_st}" if site_st and site_st != "active" else ""
            summary = f"RouterHubs 持续拨测：{up_txt}{lat_txt}{st_txt}"
            events.append(make_event(
                domain=dom,
                verdict=verdict,
                source_type="external_attestation",
                source_name="routerhubs",
                verified_at=observed_at,
                tier="external_monitor",
                summary=summary,
                metrics={
                    "uptime_7d": round(float(up7d), 2) if isinstance(up7d, (int, float)) else None,
                    "latency_ms": int(lat24) if isinstance(lat24, (int, float)) else None,
                    "site_status": site_st or None,
                },
                proof_url="https://routerhubs.com/",
            ))
        break
    return events


def fetch_routerhubs_attestations(ua: str, timeout: float = 10.0) -> list[dict[str, Any]]:
    code, body, _ = R._get("https://routerhubs.com/", ua, timeout)
    if code != 200 or not body:
        return []
    # Quantize timestamp to UTC date so repeated 6h syncs on unchanged state stay idempotent in events.jsonl
    day_ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT00:00:00+00:00")
    return parse_routerhubs_html(body.decode("utf-8", "replace"), day_ts)


def _fin_num(v: Any) -> float | None:
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        f = float(v)
        if f == f and abs(f) < 1e12:
            return f
    return None


def _norm_canvas6h(raw: Any) -> list[list[Any]]:
    """Normalize AIAPIPK canvas6h tick array into up to 12 compact [state, ts_short, ttft_ms, tps] tuples."""
    if not isinstance(raw, list):
        return []
    out: list[list[Any]] = []
    for item in raw[-12:]:
        if isinstance(item, str):
            st_raw = item.strip().lower()
            st = "ok" if st_raw in ("ok", "pass", "up", "healthy") else ("warn" if st_raw in ("warn", "slow", "fluctuating") else ("empty" if st_raw in ("", "empty", "none", "skip") else "fail"))
            out.append([st, "", None, None])
        elif isinstance(item, dict):
            st_raw = str(item.get("status") or item.get("verdict") or "").strip().lower()
            if st_raw in ("ok", "pass", "up", "healthy", "recommended"):
                st = "ok"
            elif st_raw in ("warn", "slow", "fluctuating", "billing_warn", "suspect"):
                st = "warn"
            elif st_raw in ("", "empty", "none", "skip", "unknown"):
                st = "empty"
            else:
                st = "fail"
            ts_s = str(item.get("ts") or "")[:16].replace("T", " ")
            tt = _fin_num(item.get("ttftMs") if item.get("ttftMs") is not None else item.get("ttft_ms"))
            tp = _fin_num(item.get("tps"))
            out.append([st, ts_s, int(round(tt)) if tt is not None and tt > 0 else None, round(tp, 1) if tp is not None and tp > 0 else None])
    return out


def parse_aiapipk_board(doc: Any, fallback_ts: str = "") -> list[dict[str, Any]]:
    """Parse AIAPIPK public `/api/arena/board` verification JSON into structured external_attestation events."""
    if not isinstance(doc, dict):
        return []
    board_ts = str(doc.get("updatedAt") or fallback_ts or R.now_iso())
    day_ts = f"{board_ts[:10]}T00:00:00+00:00" if len(board_ts) >= 10 and board_ts[4:5] == "-" else norm_iso(board_ts)
    events: list[dict[str, Any]] = []
    for r in doc.get("rows") or []:
        if not isinstance(r, dict):
            continue
        dom = norm_domain(str(r.get("domain") or r.get("baseUrl") or ""))
        if not dom or "." not in dom:
            continue
        raw_v = str(r.get("verdict") or "").strip().lower()
        av24 = _fin_num(r.get("availability24h"))
        av6 = _fin_num(r.get("availability6h"))
        pk7 = _fin_num(r.get("peakAvailability7d"))
        ttft = _fin_num(r.get("latestTtftMs"))
        pk_ttft = _fin_num(r.get("peakAvgTtftMs"))
        tps = _fin_num(r.get("latestTps"))
        clean24 = _fin_num(r.get("cleanRate24h"))
        trunc24 = _fin_num(r.get("streamTruncated24h"))
        canvas = _norm_canvas6h(r.get("canvas6h"))
        fraud = int(r.get("billingFraud24h") or 0)
        iq_pass = r.get("iq7dPassed")
        iq_tot = r.get("iq7dTotal")
        fake_stream = bool(r.get("fakeStreamFlag"))
        la = r.get("latestAudit") if isinstance(r.get("latestAudit"), dict) else {}
        cache_rate = _fin_num(la.get("cacheHitRate"))
        inj_tier = str(la.get("injectionTier") or "").strip()[:24] or None
        tools_st = str(la.get("toolsStatus") or "").strip()[:24] or None
        if raw_v == "billing_fraud" or fraud > 0 or fake_stream or la.get("billingFraud"):
            verdict = "fake"
            v_desc = f"检出计费/虚报Token异常（24h 异常 {fraud} 次）"
        elif raw_v == "suspect_downgrade" or la.get("verdict") == "suspect_downgrade":
            verdict = "downgraded"
            v_desc = "疑似降智/缩水"
        elif raw_v == "recommended":
            verdict = "authentic"
            v_desc = "AIAPIPK 综合体检推荐可用"
        elif raw_v == "error" or (av24 is not None and av24 < 80.0):
            verdict = "suspect"
            v_desc = "24h 可用率偏低或服务异常"
        elif raw_v == "fluctuating":
            verdict = "verified_live" if (av24 is not None and av24 >= 85.0 and fraud == 0) else "suspect"
            v_desc = "24h 可用率观测中（偶发波动）"
        else:
            continue
        model = str(r.get("canonicalModel") or r.get("modelName") or "")
        grp = str(r.get("groupName") or "")
        bits = [v_desc]
        if av24 is not None:
            bits.append(f"24h 可用率 {av24:.1f}%")
        if ttft is not None and ttft > 0:
            bits.append(f"首字 {ttft / 1000:.1f}s")
        if tps is not None and tps > 0:
            bits.append(f"{tps:.0f} tok/s")
        if isinstance(iq_tot, int) and iq_tot > 0 and isinstance(iq_pass, int):
            bits.append(f"7d 智商 {iq_pass}/{iq_tot}")
        if cache_rate is not None:
            bits.append(f"真缓存命中 {cache_rate:.0%}")
        ts_raw = str(la.get("createdAt") or "").strip() or day_ts
        metrics_out: dict[str, Any] = {
            "uptime_24h": round(av24, 2) if av24 is not None else None,
            "uptime_6h": round(av6, 2) if av6 is not None else None,
            "peak_uptime_7d": round(pk7, 2) if pk7 is not None else None,
            "ttft_ms": int(round(ttft)) if ttft is not None and ttft > 0 else None,
            "peak_ttft_ms": int(round(pk_ttft)) if pk_ttft is not None and pk_ttft > 0 else None,
            "tps": round(tps, 1) if tps is not None and tps > 0 else None,
            "clean_rate_24h": round(clean24, 2) if clean24 is not None else None,
            "stream_truncated_24h": int(round(trunc24)) if trunc24 is not None else None,
            "billing_fraud_24h": fraud,
            "iq_passed": iq_pass,
            "iq_total": iq_tot,
            "cache_hit_rate": round(cache_rate, 4) if cache_rate is not None else None,
            "injection_tier": inj_tier,
            "tools_status": tools_st,
        }
        if canvas:
            metrics_out["canvas_6h"] = canvas
        events.append(make_event(
            domain=dom,
            model=model,
            group=grp,
            verdict=verdict,
            source_type="external_attestation",
            source_name="aiapipk",
            verified_at=ts_raw,
            tier=f"external_{r.get('track') or 'arena'}",
            summary=f"AIAPIPK 盲测（{model}）：{' · '.join(bits)}",
            metrics=metrics_out,
            proof_url="https://aiapipk.com/",
        ))
    return events


def fetch_aiapipk_attestations(ua: str, timeout: float = 10.0) -> list[dict[str, Any]]:
    """Read-only fetch of AIAPIPK public arena verification JSON (zero login, zero bypass)."""
    code, body, _ = R._get("https://aiapipk.com/api/arena/board", ua, timeout)
    if code != 200 or not body:
        return []
    try:
        doc = json.loads(body.decode("utf-8", "replace"))
    except ValueError:
        return []
    return parse_aiapipk_board(doc)


def parse_tokenscanai_stats(doc: Any, fallback_ts: str = "") -> list[dict[str, Any]]:
    """Parse TokenAPI Scan public `/api/ranking/stats` automated detection ledger (strictly non-seed real runs)."""
    if not isinstance(doc, dict) or not isinstance(doc.get("data"), list):
        return []
    events: list[dict[str, Any]] = []
    day_fallback = fallback_ts or datetime.now(timezone.utc).strftime("%Y-%m-%dT00:00:00+00:00")
    for r in doc["data"]:
        if not isinstance(r, dict):
            continue
        # Strictly exclude synthetic seed scores and tiny sample sizes
        if r.get("seed_score_used"):
            continue
        total = int(r.get("total") or 0)
        if total < 5:
            continue
        dom = norm_domain(str(r.get("homepage") or r.get("domain") or ""))
        if not dom or "." not in dom:
            continue
        # Skip first-party official model vendors (reference baselines, not third-party relays)
        note = str(r.get("note") or "")
        if "官方参照基线" in note or dom in ("openai.com", "anthropic.com", "deepseek.com", "google.com", "ai.google.dev", "x.ai", "mistral.ai"):
            continue
        raw_rate = _fin_num(r.get("raw_pass_rate"))
        if raw_rate is None:
            raw_rate = _fin_num(r.get("pass_rate"))
        if raw_rate is None:
            continue
        rate = max(0.0, min(1.0, raw_rate / 100.0))
        dur = _fin_num(r.get("avg_duration"))
        svc = str(r.get("service_status") or "").lower()
        hc = r.get("health_check") if isinstance(r.get("health_check"), dict) else {}
        ep_ok = hc.get("endpoint_reachable")

        if svc in ("offline", "dead", "down") or ep_ok is False or rate < 0.60:
            verdict = "downgraded" if rate < 0.40 else "suspect"
        elif rate >= 0.92 and total >= 30 and str(r.get("confidence") or "").lower() == "high":
            verdict = "verified_live"
        elif rate >= 0.80:
            verdict = "verified_live"
        else:
            verdict = "suspect"

        last_det = str(r.get("last_detection") or "").strip()
        day_ts = f"{last_det[:10]}T00:00:00+00:00" if len(last_det) >= 10 and last_det[4:5] == "-" else day_fallback
        dur_txt = f"，平均延迟 {int(round(dur))}ms" if dur is not None and dur > 0 else ""
        conf_lbl = str(r.get("confidence_label") or r.get("confidence") or "").strip()
        summary = f"TokenAPI Scan 自动化巡检：通过率 {raw_rate:.1f}%（{total} 次样本{dur_txt}{'，' + conf_lbl if conf_lbl else ''}）"
        events.append(make_event(
            domain=dom,
            verdict=verdict,
            source_type="external_attestation",
            source_name="tokenscanai",
            verified_at=day_ts,
            tier=f"external_{str(r.get('confidence') or 'auto').lower()}",
            summary=summary,
            metrics={
                "pass_rate": round(rate, 4),
                "uptime_24h": round(raw_rate, 2),
                "samples": total,
                "latency_ms": int(round(dur)) if dur is not None and dur > 0 else None,
                "confidence": str(r.get("confidence") or "") or None,
                "service_status": svc or None,
            },
            proof_url="https://tokenscanai.com/leaderboard",
        ))
    return events


def fetch_tokenscanai_attestations(ua: str, timeout: float = 12.0) -> list[dict[str, Any]]:
    """Read-only fetch of TokenAPI Scan public automated detection ledger."""
    code, body, _ = R._get("https://tokenscanai.com/api/ranking/stats", ua, timeout)
    if code != 200 or not body:
        return []
    try:
        doc = json.loads(body.decode("utf-8", "replace"))
    except ValueError:
        return []
    return parse_tokenscanai_stats(doc)


def parse_relaypulse_status(doc: Any, fallback_ts: str = "") -> list[dict[str, Any]]:
    """Parse RelayPulse (`relaypulse.top/api/status?board=all`) real-token consumption probe ledger."""
    if not isinstance(doc, dict):
        return []
    groups = doc.get("groups") or doc.get("data") or []
    if not isinstance(groups, list):
        return []
    day_ts = fallback_ts or datetime.now(timezone.utc).strftime("%Y-%m-%dT00:00:00+00:00")
    by_dom_best: dict[str, dict[str, Any]] = {}

    for g in groups:
        if not isinstance(g, dict):
            continue
        dom = norm_domain(str(g.get("probe_url") or g.get("provider_url") or ""))
        if not dom or "." not in dom:
            continue
        layers = g.get("layers") if isinstance(g.get("layers"), list) else []
        for lay in layers:
            if not isinstance(lay, dict):
                continue
            tl = lay.get("timeline") if isinstance(lay.get("timeline"), list) else []
            valid_avails = [float(b["availability"]) for b in tl if isinstance(b, dict) and isinstance(b.get("availability"), (int, float)) and float(b["availability"]) >= 0]
            valid_lats = [float(b["latency"]) for b in tl if isinstance(b, dict) and isinstance(b.get("latency"), (int, float)) and float(b["latency"]) > 0]
            cs = lay.get("current_status") if isinstance(lay.get("current_status"), dict) else {}
            st_code = cs.get("status")
            cur_lat = _fin_num(cs.get("latency"))
            if not valid_avails and st_code in (None, -1):
                continue
            avail_pct = round(sum(valid_avails) / len(valid_avails), 2) if valid_avails else (100.0 if st_code == 1 else (50.0 if st_code == 2 else 0.0))
            lat_ms = int(round(sum(valid_lats) / len(valid_lats))) if valid_lats else (int(round(cur_lat)) if cur_lat and cur_lat > 0 else None)
            model = str(lay.get("request_model") or lay.get("model") or "")
            samples = len(valid_avails) or 1
            if avail_pct >= 95.0:
                verdict = "authentic" if samples >= 12 else "verified_live"
            elif avail_pct >= 75.0:
                verdict = "verified_live"
            elif avail_pct >= 40.0:
                verdict = "suspect"
            else:
                verdict = "downgraded"
            rec = {
                "dom": dom,
                "model": model,
                "group": str(g.get("channel_name") or g.get("service") or ""),
                "verdict": verdict,
                "avail": avail_pct,
                "lat": lat_ms,
                "samples": samples,
                "board": str(g.get("board") or "all"),
            }
            prev = by_dom_best.get(dom)
            if not prev or (samples, avail_pct) > (prev["samples"], prev["avail"]):
                by_dom_best[dom] = rec

    events: list[dict[str, Any]] = []
    for rec in by_dom_best.values():
        lat_txt = f"，均延迟 {rec['lat']}ms" if rec["lat"] else ""
        summary = f"RelayPulse 真Token拨测（{rec['model'] or '主力模型'}）：24h 可用率 {rec['avail']:.1f}%（{rec['samples']} 时段{lat_txt}）"
        events.append(make_event(
            domain=rec["dom"],
            model=rec["model"],
            group=rec["group"],
            verdict=rec["verdict"],
            source_type="external_attestation",
            source_name="relaypulse",
            verified_at=day_ts,
            tier=f"external_{rec['board']}",
            summary=summary,
            metrics={
                "uptime_24h": rec["avail"],
                "latency_ms": rec["lat"],
                "samples": rec["samples"],
            },
            proof_url="https://relaypulse.top/",
        ))
    return events


def fetch_relaypulse_attestations(ua: str, timeout: float = 18.0) -> list[dict[str, Any]]:
    code, body, _ = R._get("https://relaypulse.top/api/status?board=all", ua, timeout)
    if code != 200 or not body:
        return []
    try:
        doc = json.loads(body.decode("utf-8", "replace"))
    except ValueError:
        return []
    return parse_relaypulse_status(doc)


def parse_chunduai_rank_html(page_html: str, fallback_ts: str = "") -> list[dict[str, Any]]:
    """Parse 纯度AI (`chunduai.com/rank`) purity & authenticity leaderboard table."""
    events: list[dict[str, Any]] = []
    seen: set[str] = set()
    day_fallback = fallback_ts or datetime.now(timezone.utc).strftime("%Y-%m-%dT00:00:00+00:00")
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", page_html, re.S | re.I):
        m_host = re.search(r'href="/relay/([^"]+)"[^>]*>([^<]+)</a>', tr, re.I)
        if not m_host:
            continue
        dom = norm_domain(m_host.group(2) or m_host.group(1))
        if not dom or "." not in dom or dom in seen:
            continue
        seen.add(dom)
        tds = [re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", x))).strip() for x in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)]
        if len(tds) < 5:
            continue
        grade = tds[1] if len(tds) > 1 else ""
        score_m = re.search(r"(\d+(?:\.\d+)?)", tds[2] if len(tds) > 2 else "")
        score_v = float(score_m.group(1)) if score_m else None
        cnt_m = re.search(r"(\d+)", tds[3] if len(tds) > 3 else "")
        cnt_v = int(cnt_m.group(1)) if cnt_m else None
        v_txt = tds[4] if len(tds) > 4 else ""
        dt_m = re.search(r'datetime="(\d{4}-\d{2}-\d{2})', tr)
        ts = f"{dt_m.group(1)}T00:00:00+00:00" if dt_m else day_fallback
        if "假" in v_txt or "伪" in v_txt or grade in ("F", "D"):
            verdict = "fake" if "假" in v_txt else "downgraded"
        elif "异常" in v_txt or "风险" in v_txt or grade == "C":
            verdict = "suspect"
        elif "通过" in v_txt and (score_v is None or score_v >= 90.0):
            verdict = "authentic"
        else:
            verdict = "verified_live"
        summary = f"纯度AI 验真评级 {grade or '-'}（中位纯度 {score_v if score_v is not None else '-'}，{cnt_v or 0} 次检测，结论：{v_txt or '通过'}）"
        events.append(make_event(
            domain=dom,
            verdict=verdict,
            source_type="external_attestation",
            source_name="chunduai",
            verified_at=ts,
            tier="external_purity",
            summary=summary,
            metrics={
                "purity_score": score_v,
                "samples": cnt_v,
                "grade": grade or None,
            },
            proof_url=f"https://chunduai.com/relay/{dom}",
        ))
    return events


def fetch_chunduai_attestations(ua: str, timeout: float = 15.0) -> list[dict[str, Any]]:
    code, body, _ = R._get("https://chunduai.com/rank", ua, timeout)
    if code != 200 or not body:
        return []
    return parse_chunduai_rank_html(body.decode("utf-8", "replace"))


def parse_aisuce_html(page_html: str, fallback_ts: str = "") -> list[dict[str, Any]]:
    """Parse Ai速测 (`aisuce.cc`) capability/performance/consistency/TTFT leaderboard."""
    events: list[dict[str, Any]] = []
    seen: set[str] = set()
    day_ts = fallback_ts or datetime.now(timezone.utc).strftime("%Y-%m-%dT00:00:00+00:00")
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", page_html, re.S | re.I):
        m_host = re.search(r'<span class="host"[^>]*>([^<]+)</span>', tr, re.I)
        if not m_host:
            continue
        dom = norm_domain(m_host.group(1))
        if not _is_valid_host(dom) or dom in seen:
            continue
        seen.add(dom)
        tds = [re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", x))).strip() for x in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)]
        if len(tds) < 8:
            continue
        best_model = tds[8] if len(tds) > 8 else ""
        if best_model in ("查看", "详情", ""):
            # Aisuce redesigned rows where td[8] is an action button ("查看") have shifted columns / model slugs in host
            if best_model in ("查看", "详情"):
                continue
        sc_m = re.search(r"(\d+(?:\.\d+)?)", tds[2])
        sc_v = float(sc_m.group(1)) if sc_m else None
        has_risk = "有风险" in tds[2] or "异常" in tds[2]
        lat_m = re.search(r"(\d+(?:\.\d+)?)\s*秒", tds[6])
        ttft_m = re.search(r"(\d+(?:\.\d+)?)\s*秒", tds[7])
        lat_ms = int(round(float(lat_m.group(1)) * 1000)) if lat_m else None
        ttft_ms = int(round(float(ttft_m.group(1)) * 1000)) if ttft_m else None
        if sc_v is None:
            continue
        if sc_v < 50.0:
            verdict = "downgraded"
        elif has_risk or sc_v < 70.0:
            verdict = "suspect"
        else:
            verdict = "verified_live"
        summary = f"Ai速测综合 {sc_v:.1f} 分（{'有风险提示，' if has_risk else ''}最快首字 {ttft_ms/1000:.2f}s，均延迟 {lat_ms/1000:.2f}s）" if ttft_ms and lat_ms else f"Ai速测综合 {sc_v:.1f} 分"
        events.append(make_event(
            domain=dom,
            model=best_model,
            verdict=verdict,
            source_type="external_attestation",
            source_name="aisuce",
            verified_at=day_ts,
            tier="external_bench",
            summary=summary,
            metrics={
                "bench_score": sc_v,
                "ttft_ms": ttft_ms,
                "latency_ms": lat_ms,
            },
            proof_url="https://aisuce.cc/",
        ))
    return events


def fetch_aisuce_attestations(ua: str, timeout: float = 18.0) -> list[dict[str, Any]]:
    code, body, _ = R._get("https://aisuce.cc/", ua, timeout)
    if code != 200 or not body:
        return []
    return parse_aisuce_html(body.decode("utf-8", "replace"))


def parse_apijiance_sites(doc: Any, fallback_ts: str = "") -> list[dict[str, Any]]:
    """Parse 绿光API检测 (`apijiance.com/api/sites`) anti-shell & uptime telemetry."""
    if not isinstance(doc, dict):
        return []
    data = doc.get("data") if isinstance(doc.get("data"), dict) else doc
    cats = data.get("categories") if isinstance(data.get("categories"), list) else []
    ts_raw = str(data.get("updatedAt") or fallback_ts or datetime.now(timezone.utc).strftime("%Y-%m-%dT00:00:00+00:00"))
    day_ts = f"{ts_raw[:10]}T00:00:00+00:00" if len(ts_raw) >= 10 and ts_raw[4:5] == "-" else norm_iso(ts_raw)
    events: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for cat in cats:
        if not isinstance(cat, dict):
            continue
        model = str(cat.get("model") or "")
        for s in cat.get("sites") or []:
            if not isinstance(s, dict):
                continue
            dom = norm_domain(str(s.get("affiliateUrl") or s.get("url") or s.get("domain") or ""))
            if not dom or "." not in dom:
                continue
            key = (dom, model)
            if key in seen:
                continue
            seen.add(key)
            up_m = re.search(r"(\d+(?:\.\d+)?)", str(s.get("uptime") or ""))
            up_v = float(up_m.group(1)) if up_m else None
            lat_m = re.search(r"(\d+(?:\.\d+)?)\s*(ms|s)", str(s.get("latency") or ""), re.I)
            lat_ms = None
            if lat_m:
                lv = float(lat_m.group(1))
                lat_ms = int(round(lv if lat_m.group(2).lower() == "ms" else lv * 1000))
            fake_txt = str(s.get("fakeRate") or "")
            st_txt = str(s.get("status") or "").lower()
            if st_txt in ("offline", "down") or (up_v is not None and up_v < 70.0):
                verdict = "downgraded"
            elif any(k in fake_txt for k in ("高", "严重", "套壳", "掺水")):
                verdict = "suspect"
            elif up_v is not None and up_v >= 95.0:
                verdict = "verified_live"
            else:
                verdict = "suspect"
            summary = f"绿光检测（{model or '主力'}）：在线 {up_v if up_v is not None else '-'}%，套壳评估「{fake_txt or '正常'}」" + (f"，延迟 {lat_ms/1000:.1f}s" if lat_ms else "")
            events.append(make_event(
                domain=dom,
                model=model,
                group=str(s.get("group") or ""),
                verdict=verdict,
                source_type="external_attestation",
                source_name="apijiance",
                verified_at=day_ts,
                tier="external_antishell",
                summary=summary,
                metrics={"uptime_24h": up_v, "latency_ms": lat_ms},
                proof_url="https://apijiance.com/",
            ))
    return events


def fetch_apijiance_attestations(ua: str, timeout: float = 12.0) -> list[dict[str, Any]]:
    code, body, _ = R._get("https://apijiance.com/api/sites", ua, timeout)
    if code != 200 or not body:
        return []
    try:
        doc = json.loads(body.decode("utf-8", "replace"))
    except ValueError:
        return []
    return parse_apijiance_sites(doc)


def fetch_welfare_hub_attestations(ua: str, timeout: float = 12.0) -> list[dict[str, Any]]:
    """Fetch auto-probed Chinese AI welfare / 公益站 live status feeds (wynx1123 + panxunying)."""
    events: list[dict[str, Any]] = []
    seen: set[str] = set()
    repos = [
        ("https://raw.githubusercontent.com/wynx1123/ai-welfare-hub/main/data/sites.json",
         "https://raw.githubusercontent.com/wynx1123/ai-welfare-hub/main/data/live.json",
         "https://github.com/wynx1123/ai-welfare-hub"),
        ("https://raw.githubusercontent.com/panxunying/ai-coding-welfare/main/data/sites.json",
         "https://raw.githubusercontent.com/panxunying/ai-coding-welfare/main/data/live.json",
         "https://github.com/panxunying/ai-coding-welfare"),
    ]
    for s_url, l_url, proof in repos:
        c1, b1, _ = R._get(s_url, ua, timeout)
        c2, b2, _ = R._get(l_url, ua, timeout)
        if c1 != 200 or c2 != 200 or not b1 or not b2:
            continue
        try:
            sd = json.loads(b1.decode("utf-8", "replace"))
            ld = json.loads(b2.decode("utf-8", "replace"))
        except ValueError:
            continue
        s_list = sd.get("sites") if isinstance(sd, dict) else (sd if isinstance(sd, list) else [])
        id_to_dom: dict[str, str] = {}
        for s in s_list or []:
            if isinstance(s, dict) and s.get("id"):
                d = norm_domain(str(s.get("signupUrl") or s.get("url") or s.get("apiUrl") or s.get("baseUrl") or ""))
                if d and "." in d:
                    id_to_dom[str(s["id"])] = d
        l_list = ld.get("sites") if isinstance(ld, dict) else (ld if isinstance(ld, list) else [])
        for r in l_list or []:
            if not isinstance(r, dict):
                continue
            sid = str(r.get("id") or "")
            dom = id_to_dom.get(sid) or norm_domain(str(r.get("url") or ""))
            if not dom or "." not in dom or dom in seen:
                continue
            seen.add(dom)
            api_ok = bool(r.get("apiOk") or r.get("online"))
            lat = _fin_num(r.get("latencyMs"))
            ts_raw = str(r.get("checkedAt") or ld.get("generatedAt") or "")
            day_ts = f"{ts_raw[:10]}T00:00:00+00:00" if len(ts_raw) >= 10 and ts_raw[4:5] == "-" else datetime.now(timezone.utc).strftime("%Y-%m-%dT00:00:00+00:00")
            verdict = "verified_live" if api_ok else "suspect"
            summary = f"开源公益站 6h 自动拨测：{'接口在线' if api_ok else '探活异常'}" + (f"，响应 {int(round(lat))}ms" if lat and lat > 0 else "")
            events.append(make_event(
                domain=dom,
                verdict=verdict,
                source_type="external_attestation",
                source_name="welfare_hub",
                verified_at=day_ts,
                tier="external_welfare",
                summary=summary,
                metrics={"latency_ms": int(round(lat)) if lat and lat > 0 else None, "uptime_24h": 100.0 if api_ok else 0.0},
                proof_url=proof,
            ))
    return events


def import_self_probes(data_dir: Path | None = None) -> list[dict[str, Any]]:
    """Bridge local `data/probes.json` (Stage 2 self-probe aggregator) into verification events."""
    p = (data_dir or DATA) / "probes.json"
    if not p.exists():
        return []
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
    except ValueError:
        return []
    out: list[dict[str, Any]] = []

    def observations():
        for dom, station in (doc.get("stations", doc) if isinstance(doc, dict) else {}).items():
            if not isinstance(station, dict):
                continue
            groups = station.get("group_routes") or {}
            if groups:
                for group, models in groups.items():
                    for model, summary in models.items():
                        yield dom, group, model, summary
            else:
                yield dom, station.get("group") or "", station.get("canonical") or station.get("model") or "", station

    for dom, group, model, pr in observations():
        if not isinstance(pr, dict) or not pr.get("total_samples"):
            continue
        total = int(pr.get("total_samples") or 0)
        ok_n = int(pr.get("ok_samples") or 0)
        sr = float(pr.get("success_rate") or 0.0)
        tamper = int(pr.get("tamper_accepted_count") or 0)
        auth_r = pr.get("auth_pass_rate")
        iq_r = pr.get("iq_pass_rate")
        ctx_r = pr.get("context_pass_rate")
        drift = pr.get("billing_drift_pct")
        billing_n = int(pr.get("billing_samples") or 0)
        reasons = pr.get("downgrade_reasons") or []

        if tamper > 0:
            verdict = "fake"
        elif (
            pr.get("downgrade_alert")
            or (isinstance(iq_r, (int, float)) and iq_r < 0.65)
            or (isinstance(ctx_r, (int, float)) and ctx_r < 0.65)
        ):
            verdict = "downgraded"
        elif isinstance(drift, (int, float)) and billing_n >= 2 and drift > 50.0:
            verdict = "fake"
        elif (isinstance(auth_r, (int, float)) and auth_r < 0.85) or (
            isinstance(drift, (int, float)) and billing_n >= 2 and drift > 15.0
        ):
            verdict = "suspect"
        elif ok_n <= 0:
            # All probes failed operationally (e.g. 402 low_balance / 503); never misclassify as verified_live or fake.
            continue
        elif (
            pr.get("passed_stage2")
            or pr.get("stage2_eligible")
            or (
                isinstance(auth_r, (int, float))
                and auth_r >= 0.85
                and isinstance(iq_r, (int, float))
                and iq_r >= 0.65
            )
        ):
            verdict = "authentic"
        elif sr >= 0.5:
            verdict = "verified_live"
        else:
            verdict = "suspect"

        bits = [f"成功率 {sr:.0%}"]
        if isinstance(auth_r, (int, float)):
            bits.append(f"真伪 {auth_r:.0%}")
        if isinstance(iq_r, (int, float)):
            bits.append(f"智商 {iq_r:.0%}")
        if isinstance(ctx_r, (int, float)):
            bits.append(f"长文 {ctx_r:.0%}")
        if isinstance(drift, (int, float)) and billing_n > 0:
            bits.append(f"计费漂移 {drift:+.1f}%")
        if tamper > 0:
            bits.append(f"接受篡改签名 {tamper} 次")
        if reasons:
            bits.append("；".join(str(x) for x in reasons[:2]))

        avg_ttft = _fin_num(pr.get("avg_ttft_ms"))
        p95_ttft = _fin_num(pr.get("p95_ttft_ms"))
        avg_tpot = _fin_num(pr.get("avg_tpot_ms"))
        avg_tps = _fin_num(pr.get("avg_tps"))
        derived_tps = round(avg_tps, 1) if (avg_tps is not None and avg_tps > 0) else (round(1000.0 / avg_tpot, 1) if (avg_tpot is not None and avg_tpot > 0) else None)
        cache_r = _fin_num(pr.get("cache_hit_rate"))
        tool_r = _fin_num(pr.get("tool_call_pass_rate"))
        canvas_12: list[list[Any]] = []
        daily = pr.get("daily")
        if isinstance(daily, list):
            daily = {row[0]: {"ok": row[1], "total": row[2]} for row in daily
                     if isinstance(row, list) and len(row) >= 3 and isinstance(row[0], str)
                     and all(type(x) is int and x >= 0 for x in row[1:3])}
        if isinstance(daily, dict):
            for day_k in sorted(daily.keys())[-12:]:
                dv = daily.get(day_k) or {}
                dtot = int(dv.get("total") or 0)
                dok = int(dv.get("ok") or 0)
                st_c = "empty" if dtot <= 0 else ("ok" if dok == dtot else ("warn" if dok > 0 else "fail"))
                dtt = _fin_num(dv.get("avg_ttft_ms"))
                canvas_12.append([st_c, str(day_k)[:10], int(round(dtt)) if dtt is not None and dtt > 0 else None, None])

        self_metrics: dict[str, Any] = {
            "window_days": pr.get("window_days"),
            "billing_samples": billing_n,
            "passed_stage2": pr.get("passed_stage2"),
            "reasoning_tokens": pr.get("reasoning_tokens", pr.get("rt")),
            "iq_score": pr.get("iq_score"),
            "success_rate": pr.get("success_rate"),
            "auth_pass_rate": auth_r,
            "iq_pass_rate": iq_r,
            "context_pass_rate": ctx_r,
            "billing_drift_pct": drift,
            "tamper_accepted_count": tamper,
            "samples": total,
            "ttft_ms": int(round(avg_ttft)) if avg_ttft is not None and avg_ttft > 0 else None,
            "p95_ttft_ms": int(round(p95_ttft)) if p95_ttft is not None and p95_ttft > 0 else None,
            "tps": derived_tps,
            "cache_hit_rate": round(cache_r, 4) if cache_r is not None else None,
            "tool_call_pass_rate": round(tool_r, 4) if tool_r is not None else None,
        }
        if canvas_12:
            self_metrics["canvas_12"] = canvas_12

        out.append(make_event(
            domain=dom,
            verdict=verdict,
            source_type="self_probe",
            group=group, model=model,
            source_name="agentied",
            verified_at=str(pr.get("last_probed_at") or R.now_iso()),
            tier=str(pr.get("verified_tier") or "L1"),
            summary=f"本站探针实测（{total} 样本）：{' · '.join(bits)}",
            metrics=self_metrics,
            proof_url=f"https://agentied.work/site/{norm_domain(dom)}/",
        ))
    return out


# ---------------------------------------------------------------- CLI
def cmd_sync_external(args: argparse.Namespace) -> None:
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    evs: list[dict[str, Any]] = []
    hv = fetch_hvoyai_attestations(ua, args.timeout)
    rh = fetch_routerhubs_attestations(ua, args.timeout)
    pk = fetch_aiapipk_attestations(ua, args.timeout)
    ts = fetch_tokenscanai_attestations(ua, args.timeout)
    rp = fetch_relaypulse_attestations(ua, max(15.0, args.timeout))
    cd = fetch_chunduai_attestations(ua, max(15.0, args.timeout))
    au = fetch_aisuce_attestations(ua, max(18.0, args.timeout))
    aj = fetch_apijiance_attestations(ua, args.timeout)
    wh = fetch_welfare_hub_attestations(ua, args.timeout)
    for chunk in (hv, rh, pk, ts, rp, cd, au, aj, wh):
        evs.extend(chunk)
    added = append_events(evs)
    all_evs = load_events()
    latest = reduce_ledger(all_evs)
    save_latest(latest)
    print(json.dumps({
        "fetched": {
            "hvoyai": len(hv), "routerhubs": len(rh), "aiapipk": len(pk),
            "tokenscanai": len(ts), "relaypulse": len(rp), "chunduai": len(cd),
            "aisuce": len(au), "apijiance": len(aj), "welfare_hub": len(wh),
        },
        "added_new_events": added,
        "total_events": latest["total_events"],
        "verified_stations": latest["verified_stations"],
        "verdict_counts": latest["verdict_counts"],
        "source_station_counts": latest["source_station_counts"],
    }, ensure_ascii=False, indent=2))


def cmd_import_probes(_args: argparse.Namespace) -> None:
    evs = import_self_probes()
    added = append_events(evs)
    latest = reduce_ledger(load_events())
    save_latest(latest)
    print(f"import-probes: bridged={len(evs)} added={added} total_stations={latest['verified_stations']}")


def cmd_record(args: argparse.Namespace) -> None:
    ev = make_event(
        domain=args.domain,
        model=args.model or "",
        group=args.group or "",
        verdict=args.verdict,
        source_type=args.source_type,
        source_name=args.source_name,
        verified_at=args.verified_at,
        tier=args.tier or "",
        summary=args.summary or "",
        proof_url=args.proof_url or "",
    )
    added = append_events([ev])
    latest = reduce_ledger(load_events())
    save_latest(latest)
    print(json.dumps({"added": added, "event": ev, "domain_latest": latest["stations"].get(ev["domain"])}, ensure_ascii=False, indent=2))


def cmd_reduce(_args: argparse.Namespace) -> None:
    latest = reduce_ledger(load_events())
    save_latest(latest)
    print(f"reduce: events={latest['total_events']} verified_stations={latest['verified_stations']} verdicts={latest['verdict_counts']}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    se = sub.add_parser("sync-external")
    se.add_argument("--timeout", type=float, default=10.0)
    se.set_defaults(func=cmd_sync_external)

    ip = sub.add_parser("import-probes")
    ip.set_defaults(func=cmd_import_probes)

    rc = sub.add_parser("record")
    rc.add_argument("--domain", required=True)
    rc.add_argument("--verdict", required=True, choices=VALID_VERDICTS)
    rc.add_argument("--source-type", default="external_attestation", choices=VALID_SOURCE_TYPES)
    rc.add_argument("--source-name", default="manual")
    rc.add_argument("--model", default="")
    rc.add_argument("--group", default="")
    rc.add_argument("--tier", default="")
    rc.add_argument("--verified-at", default="")
    rc.add_argument("--summary", default="")
    rc.add_argument("--proof-url", default="")
    rc.set_defaults(func=cmd_record)

    rd = sub.add_parser("reduce")
    rd.set_defaults(func=cmd_reduce)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
