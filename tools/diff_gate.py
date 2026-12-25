"""Gate 8: Cross-Run Diff Circuit Breaker, Watchlist Builder & Optional Alert Webhook (stdlib only).

Protects unattended auto-deploy pipelines (`daily-refresh.yml`, `hourly-hot-refresh.yml`) from pushing
catastrophic upstream/FX/scraper regressions while emitting `data/ops/watchlist.json` for targeted
screenshot re-capture (`capture_shots.py --from-watchlist`) and sentinel top-up / authenticity alerts.

Hard circuit breakers (exit 1 under `--strict`):
  1. `stage1_drop`: active Stage-1 priced station count drops > 15% vs baseline (when baseline >= 20).
  2. `top50_collapse`: > 20% of baseline Top-50 stations disappear, turn inactive, or lose >= 50% models.
  3. `price_scale_shift`: >= 30% of flagship repriced rows in the latest run jump >= 4x or drop <= 0.25x
     simultaneously (when >= 20 flagship repriced rows exist).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"

FLAGSHIP_RE = re.compile(
    r"(?:^|/)(?:claude|gpt-|o[134](?:-|$)|deepseek|gemini|kimi|qwen|glm-|grok|llama)",
    re.I,
)

STAGE1_DROP_LIMIT = 0.15
TOP50_COLLAPSE_LIMIT = 0.20
TOP50_MODEL_LOSS_RATIO = 0.50
PRICE_SCALE_MIN_ROWS = 20
PRICE_SCALE_RATIO_HIGH = 4.0
PRICE_SCALE_RATIO_LOW = 0.25
PRICE_SCALE_FRACTION_LIMIT = 0.30
SURGE_WATCH_RATIO = 1.30
RESNAP_CAP = 40


def _read_json(path: Path | None, default: Any) -> Any:
    if path is None or not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return default


def load_baseline_state(
    *,
    baseline_state: Path | None = None,
    baseline_git_ref: str = "",
    state_rel_path: str = "data/stations-state.json",
    repo_root: Path = ROOT,
) -> tuple[dict[str, Any] | None, str]:
    """Load baseline stations-state dict from file or `git show <ref>:<path>`. Returns (dict|None, source)."""
    if baseline_state is not None:
        doc = _read_json(baseline_state, None)
        if isinstance(doc, dict):
            return doc, str(baseline_state)
        return None, "missing_file"
    ref = str(baseline_git_ref or "").strip()
    if not ref:
        return None, "none"
    rel = state_rel_path.replace("\\", "/").lstrip("./")
    try:
        r = subprocess.run(
            ["git", "show", f"{ref}:{rel}"],
            cwd=str(repo_root),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=15,
        )
        if r.returncode == 0 and r.stdout.strip():
            obj = json.loads(r.stdout)
            if isinstance(obj, dict):
                return obj, f"git:{ref}:{rel}"
    except Exception:  # noqa: BLE001
        pass
    return None, "git_unavailable"


def _model_count(st: dict[str, Any]) -> int | None:
    """Return explicit parsed/models count when present in a state record, else None."""
    for k in ("parsed", "models_count", "mc"):
        v = st.get(k)
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            return int(v)
    return None


def is_active_stage1(st: Any) -> bool:
    """Determine whether a `stations-state.json` entry represents a live Stage-1 priced station."""
    if not isinstance(st, dict):
        return False
    if st.get("ok") is False:
        return False
    fails = int(st.get("consecutive_failures") or 0)
    if fails >= 3:
        return False
    mc = _model_count(st)
    if mc is not None:
        return mc > 0
    if not st.get("last_success_at"):
        return False
    http_code = st.get("last_pricing_http")
    if isinstance(http_code, int) and http_code in (401, 403) and fails >= 1:
        return False
    return True


def _top_baseline_domains(base_state: dict[str, Any], limit: int = 50) -> list[str]:
    """Select Top-N reliable/richest public baseline Stage-1 stations (1 per operator root-model cluster)."""
    active: list[tuple[tuple[int, int, int], str, str]] = []
    for dom, st in base_state.items():
        if not is_active_stage1(st):
            continue
        if st.get("auth_required") is True:
            continue
        mc = _model_count(st)
        mc_rank = -(mc if mc is not None else -1)
        fails = int(st.get("consecutive_failures") or 0)
        both_200 = 0 if (st.get("last_pricing_http") == 200 and st.get("last_status_http") == 200) else 1
        ts = str(st.get("last_success_at") or "")
        active.append(((mc_rank, fails, both_200), ts, dom))
    active.sort(key=lambda x: x[2])
    active.sort(key=lambda x: x[1], reverse=True)
    active.sort(key=lambda x: x[0])

    def _base_key(d: str) -> str:
        d = d.lower().strip(".")
        parts = d.split(".")
        if len(parts) >= 3:
            if parts[0] in (
                "api", "www", "cn", "us", "hk", "jp", "sg", "eu", "cf", "vip", "pro",
                "ultra", "coultra", "direct", "node", "cdn", "fast", "beta", "new",
                "main", "sub", "sub2", "app", "proxy", "edge", "go", "model", "models",
                "codex", "codex-origin", "claude", "openai", "one-api", "new-api",
            ):
                return ".".join(parts[1:])
        return d

    chosen: list[str] = []
    seen_bases: set[str] = set()
    for _rank, _ts, dom in active:
        bk = _base_key(dom)
        if bk in seen_bases:
            continue
        seen_bases.add(bk)
        chosen.append(dom)
        if len(chosen) >= limit:
            break
    return chosen


def _extract_change_price(val: Any) -> float | None:
    """Extract main CNY price from a `changes.json` `old`/`new` tuple, dict, or number."""
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        return float(val) if val > 0 else None
    if isinstance(val, list) and len(val) >= 4:
        kind = str(val[0] or "token")
        px = val[1] if kind == "token" else val[3]
        if isinstance(px, (int, float)) and not isinstance(px, bool) and px > 0:
            return float(px)
        return None
    if isinstance(val, dict):
        for k in ("input_cny", "call_cny", "price_cny", "cny", "price"):
            px = val.get(k)
            if isinstance(px, (int, float)) and not isinstance(px, bool) and px > 0:
                return float(px)
    return None


def _is_flagship_model(model: Any) -> bool:
    return bool(FLAGSHIP_RE.search(str(model or "").strip()))


def run_diff_gate(
    *,
    cur_state: dict[str, Any],
    base_state: dict[str, Any] | None = None,
    base_source: str = "none",
    changes: list[dict[str, Any]] | None = None,
    verifications: dict[str, Any] | None = None,
    probes: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Run all Gate-8 circuit breakers + watchlist extractors purely in memory."""
    hard_fails: list[str] = []
    warnings: list[str] = []
    cur_state = cur_state if isinstance(cur_state, dict) else {}
    changes = changes if isinstance(changes, list) else []
    verifications = verifications if isinstance(verifications, dict) else {}
    probes = probes if isinstance(probes, dict) else {}

    cur_active = {d for d, s in cur_state.items() if is_active_stage1(s)}
    stats: dict[str, Any] = {
        "baseline_source": base_source,
        "cur_stage1_active": len(cur_active),
        "base_stage1_active": None,
        "stage1_drop_pct": None,
        "top50_checked": 0,
        "top50_collapsed": 0,
        "latest_changes_run_at": "",
        "flagship_repriced": 0,
        "flagship_extreme_scale": 0,
    }

    # --- Circuit Breakers 1 & 2: Stage-1 drop & Top-50 collapse (require baseline)
    if base_state is None:
        warnings.append("no_baseline: skipped cross-run Stage-1 drop & Top-50 collapse checks")
    else:
        base_active = {d for d, s in base_state.items() if is_active_stage1(s)}
        n_base = len(base_active)
        n_cur = len(cur_active)
        stats["base_stage1_active"] = n_base
        base_pub = {d for d in base_active if base_state[d].get("auth_required") is not True}
        cur_pub = {d for d in cur_active if cur_state[d].get("auth_required") is not True}
        n_base_cmp = len(base_pub) if len(base_pub) >= 20 else n_base
        n_cur_cmp = len(cur_pub) if len(base_pub) >= 20 else n_cur
        if n_base_cmp >= 20:
            drop_frac = (n_base_cmp - n_cur_cmp) / float(n_base_cmp)
            stats["stage1_drop_pct"] = round(drop_frac * 100.0, 2)
            if drop_frac > STAGE1_DROP_LIMIT:
                hard_fails.append(
                    f"stage1_drop: active Stage-1 stations dropped {drop_frac * 100:.1f}% "
                    f"({n_base_cmp} -> {n_cur_cmp}, threshold >{STAGE1_DROP_LIMIT * 100:.0f}%)"
                )

            top50 = _top_baseline_domains(base_state, limit=50)
            collapsed: list[str] = []
            for dom in top50:
                c_st = cur_state.get(dom)
                if not is_active_stage1(c_st):
                    collapsed.append(dom)
                    continue
                b_mc = _model_count(base_state[dom])
                c_mc = _model_count(c_st)  # type: ignore[arg-type]
                if b_mc and b_mc > 0 and c_mc is not None and c_mc <= b_mc * TOP50_MODEL_LOSS_RATIO:
                    collapsed.append(dom)
            stats["top50_checked"] = len(top50)
            stats["top50_collapsed"] = len(collapsed)
            if top50 and (len(collapsed) / float(len(top50))) > TOP50_COLLAPSE_LIMIT:
                hard_fails.append(
                    f"top50_collapse: {len(collapsed)}/{len(top50)} ({len(collapsed) / len(top50) * 100:.1f}%) "
                    f"baseline Top-50 stations vanished or lost >=50% models (e.g. {', '.join(collapsed[:5])})"
                )

    # --- Circuit Breaker 3 & Watchlist Signal 1: Latest changes.json run
    latest_run = max((str(c.get("run_at") or "") for c in changes if isinstance(c, dict)), default="")
    stats["latest_changes_run_at"] = latest_run
    latest_rows = [c for c in changes if isinstance(c, dict) and str(c.get("run_at") or "") == latest_run] if latest_run else []

    flagship_repriced = 0
    flagship_extreme = 0
    surge_counts: Counter[str] = Counter()
    removed_counts: Counter[str] = Counter()

    for c in latest_rows:
        ctype = str(c.get("type") or "")
        dom = str(c.get("domain") or "").strip().lower()
        model = str(c.get("model") or "")
        if ctype == "removed" and dom:
            removed_counts[dom] += 1
            continue
        if ctype in ("up", "down"):
            o_px = _extract_change_price(c.get("old"))
            n_px = _extract_change_price(c.get("new"))
            if o_px and n_px:
                ratio = n_px / o_px
                if _is_flagship_model(model):
                    flagship_repriced += 1
                    if ratio >= PRICE_SCALE_RATIO_HIGH or ratio <= PRICE_SCALE_RATIO_LOW:
                        flagship_extreme += 1
                if ctype == "up" and ratio >= SURGE_WATCH_RATIO and dom:
                    surge_counts[dom] += 1

    stats["flagship_repriced"] = flagship_repriced
    stats["flagship_extreme_scale"] = flagship_extreme
    if flagship_repriced >= PRICE_SCALE_MIN_ROWS:
        frac = flagship_extreme / float(flagship_repriced)
        if frac >= PRICE_SCALE_FRACTION_LIMIT:
            hard_fails.append(
                f"price_scale_shift: {flagship_extreme}/{flagship_repriced} ({frac * 100:.1f}%) "
                f"flagship repriced records jumped >=4x or dropped <=0.25x in run {latest_run}"
            )

    # --- Watchlist Signals 2 & 3: Verifications & Probes
    verdict_alerts: list[dict[str, Any]] = []
    seen_verdict_doms: set[str] = set()
    v_stations = verifications.get("stations") if isinstance(verifications.get("stations"), dict) else {}
    for dom, rec in sorted(v_stations.items()):
        if not isinstance(rec, dict):
            continue
        vd = str(rec.get("verdict") or "").lower()
        if vd in ("fake", "downgraded"):
            d_low = str(dom).strip().lower()
            seen_verdict_doms.add(d_low)
            verdict_alerts.append({
                "domain": d_low,
                "verdict": vd,
                "source": str(rec.get("source_name") or rec.get("source_type") or "verification"),
                "summary": str(rec.get("summary") or "")[:160],
            })

    low_balance_alerts: list[dict[str, Any]] = []
    p_stations = probes.get("stations") if isinstance(probes.get("stations"), dict) else {}
    for dom, rec in sorted(p_stations.items()):
        if not isinstance(rec, dict):
            continue
        d_low = str(dom).strip().lower()
        if rec.get("downgrade_alert") is True:
            if d_low not in seen_verdict_doms:
                seen_verdict_doms.add(d_low)
                verdict_alerts.append({
                    "domain": d_low,
                    "verdict": "downgraded",
                    "source": "self_probe",
                    "summary": str(rec.get("downgrade_reason") or rec.get("summary") or "probe downgrade_alert")[:160],
                })
        if rec.get("low_balance_alert") is True:
            low_balance_alerts.append({
                "domain": d_low,
                "balance_cny": rec.get("balance_cny"),
                "balance_usd": rec.get("balance_usd"),
                "note": str(rec.get("low_balance_note") or "sentinel balance below threshold")[:120],
            })

    # Prioritize resnap_domains: verdict alerts first, then price surges (>=30%), then removals (capped at 40)
    resnap_domains: list[str] = []
    seen_resnap: set[str] = set()

    def _add_resnap(d: str) -> None:
        if d and d not in seen_resnap and len(resnap_domains) < RESNAP_CAP:
            seen_resnap.add(d)
            resnap_domains.append(d)

    for va in verdict_alerts:
        _add_resnap(va["domain"])
    for dom, _cnt in surge_counts.most_common():
        _add_resnap(dom)
    for dom, _cnt in removed_counts.most_common():
        _add_resnap(dom)

    if surge_counts:
        warnings.append(f"price_surge_watch: {len(surge_counts)} station(s) had >=30% price hikes in latest run")
    if removed_counts:
        warnings.append(f"model_removal_watch: {len(removed_counts)} station(s) removed models in latest run")
    if verdict_alerts:
        warnings.append(f"verdict_alerts: {len(verdict_alerts)} fake/downgraded station(s) flagged")
    if low_balance_alerts:
        warnings.append(f"low_balance_alerts: {len(low_balance_alerts)} sentinel probe account(s) low on balance")

    return {
        "gate": "8_cross_run_diff",
        "generated_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "passed": len(hard_fails) == 0,
        "hard_fails": hard_fails,
        "warnings": warnings,
        "stats": stats,
        "resnap_domains": resnap_domains,
        "verdict_alerts": verdict_alerts,
        "low_balance_alerts": low_balance_alerts,
    }


def write_watchlist(report: dict[str, Any], out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    doc = {
        "schema_version": 1,
        "generated_at": report["generated_at"],
        "passed": report["passed"],
        "resnap_domains": report["resnap_domains"],
        "verdict_alerts": report["verdict_alerts"],
        "low_balance_alerts": report["low_balance_alerts"],
    }
    out_path.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def format_summary_md(report: dict[str, Any]) -> str:
    st = report["stats"]
    status = "PASS" if report["passed"] else "BLOCKED (HARD FAIL)"
    lines = [
        f"## Gate 8: Cross-Run Diff Circuit Breaker — **{status}**",
        "",
        f"- Active Stage-1 stations: **{st['cur_stage1_active']}**"
        + (f" (baseline: {st['base_stage1_active']}, drop: {st['stage1_drop_pct']}%)" if st["base_stage1_active"] is not None else " (no baseline)"),
        f"- Top-50 collapse check: **{st['top50_collapsed']}/{st['top50_checked']}**",
        f"- Flagship scale shift check: **{st['flagship_extreme_scale']}/{st['flagship_repriced']}** (latest run `{st['latest_changes_run_at'] or 'n/a'}`)",
        f"- Watchlist resnap queue: **{len(report['resnap_domains'])}** domains",
    ]
    if report["hard_fails"]:
        lines += ["", "### Hard Fails (Deploy Blocked)"] + [f"- `{h}`" for h in report["hard_fails"]]
    if report["verdict_alerts"]:
        lines += ["", "### Verdict Alerts"] + [
            f"- `{v['domain']}` ({v['verdict']}, {v['source']}): {v['summary']}" for v in report["verdict_alerts"][:10]
        ]
    if report["low_balance_alerts"]:
        lines += ["", "### Sentinel Low-Balance Alerts"] + [
            f"- `{b['domain']}`: {b['note']}" for b in report["low_balance_alerts"][:10]
        ]
    if report["warnings"]:
        lines += ["", "### Warnings"] + [f"- {w}" for w in report["warnings"]]
    return "\n".join(lines) + "\n"


def send_webhook(report: dict[str, Any], webhook_url: str, *, timeout: float = 8.0) -> bool:
    """POST compact alert JSON to Feishu/DingTalk/Slack/generic webhook. Never raises or leaks URL."""
    url = str(webhook_url or "").strip()
    if not url.startswith(("http://", "https://")):
        return False
    if not (report["hard_fails"] or report["verdict_alerts"] or report["low_balance_alerts"]):
        return False
    status = "BLOCKED" if report["hard_fails"] else "ALERT"
    title = f"[API 比价雷达 Gate 8] {status}"
    parts = [title]
    if report["hard_fails"]:
        parts.append("硬熔断: " + "; ".join(report["hard_fails"][:3]))
    if report["verdict_alerts"]:
        parts.append("真伪预警(" + str(len(report["verdict_alerts"])) + "): " + ", ".join(v["domain"] for v in report["verdict_alerts"][:6]))
    if report["low_balance_alerts"]:
        parts.append("探针余额低(" + str(len(report["low_balance_alerts"])) + "): " + ", ".join(b["domain"] for b in report["low_balance_alerts"][:6]))
    text = "\n".join(parts)
    payload = {
        "title": title,
        "text": text,
        "msg_type": "text",
        "content": {"text": text},
    }
    try:
        req = urllib.request.Request(
            url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json; charset=utf-8", "User-Agent": "RelayDiffGate/1.0"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return 200 <= int(resp.status) < 300
    except Exception:  # noqa: BLE001
        return False


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Gate 8: Cross-run diff circuit breaker & watchlist builder")
    ap.add_argument("--baseline-git-ref", default="", help="Git ref for baseline stations-state.json (e.g. HEAD)")
    ap.add_argument("--baseline-state", default="", help="Explicit path to baseline stations-state.json")
    ap.add_argument("--state", default=str(DATA / "stations-state.json"), help="Current stations-state.json path")
    ap.add_argument("--changes", default=str(DATA / "changes.json"), help="Current changes.json path")
    ap.add_argument("--verifications", default=str(DATA / "verifications" / "latest.json"), help="Verifications latest.json path")
    ap.add_argument("--probes", default=str(DATA / "probes.json"), help="Probes summary JSON path")
    ap.add_argument("--watchlist-out", default=str(DATA / "ops" / "watchlist.json"), help="Output watchlist JSON path")
    ap.add_argument("--summary-md", default="", help="Optional path to append Markdown summary (defaults to $GITHUB_STEP_SUMMARY)")
    ap.add_argument("--webhook-env", default="ALERT_WEBHOOK_URL", help="Env var holding optional alert webhook URL")
    ap.add_argument("--strict", action="store_true", help="Exit 1 when any hard circuit breaker trips")
    args = ap.parse_args(argv)

    state_path = Path(args.state)
    cur_state = _read_json(state_path, {})
    changes = _read_json(Path(args.changes), [])
    verifs = _read_json(Path(args.verifications), {})
    probes = _read_json(Path(args.probes), {})

    try:
        rel_state = state_path.resolve().relative_to(ROOT.resolve()).as_posix()
    except ValueError:
        rel_state = "data/stations-state.json"

    base_state, base_source = load_baseline_state(
        baseline_state=Path(args.baseline_state) if args.baseline_state else None,
        baseline_git_ref=args.baseline_git_ref,
        state_rel_path=rel_state,
        repo_root=ROOT,
    )
    report = run_diff_gate(
        cur_state=cur_state,
        base_state=base_state,
        base_source=base_source,
        changes=changes,
        verifications=verifs,
        probes=probes,
    )

    if args.watchlist_out:
        write_watchlist(report, Path(args.watchlist_out))

    md_target = args.summary_md or os.environ.get("GITHUB_STEP_SUMMARY", "")
    if md_target:
        try:
            p_md = Path(md_target)
            p_md.parent.mkdir(parents=True, exist_ok=True)
            with p_md.open("a", encoding="utf-8") as fh:
                fh.write(format_summary_md(report) + "\n")
        except OSError:
            pass

    wh_url = os.environ.get(args.webhook_env, "") if args.webhook_env else ""
    if wh_url:
        report["webhook_sent"] = send_webhook(report, wh_url)

    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 1 if (args.strict and not report["passed"]) else 0


if __name__ == "__main__":
    raise SystemExit(main())
