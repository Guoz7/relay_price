"""Full-fleet station maintenance ledger & read-only closed-station registration-gate auditor.

Maintains visibility across ALL seeded relays (Stage 1 public pricing + Stage 0 closed/login-gated/
Sub2API/custom API gateways) and safely manages gitignored read-only auth credentials in
`data/auth-targets.local.json` (never committed to git, never written into snapshots or dist/).

Usage:
  py -3.12 tools/station_registry.py audit-closed --workers 96   # read-only /api/status gate audit of all 401 stations
  py -3.12 tools/station_registry.py export                      # emit data/ops/station-ledger.csv & summary JSON
  py -3.12 tools/station_registry.py verify-auth                 # test configured entries in data/auth-targets.local.json
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
import refresh as R  # noqa: E402

DATA = R.DATA
OPS_DIR = DATA / "ops"
AUDIT_FILE = DATA / "closed-auth-audit.json"
SOURCES_FILE = DATA / "mine-sources.json"
INTEL_FILE = DATA / "intel.json"


def _load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return default


def _flag(v: Any) -> bool | None:
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)) and v in (0, 1):
        return bool(v)
    if isinstance(v, str) and v.strip().lower() in ("true", "false", "1", "0"):
        return v.strip().lower() in ("true", "1")
    return None


def classify_gate(status: dict[str, Any] | None, http_code: int | None) -> str:
    """Classify a login-gated (401) station by its public /api/status registration requirements."""
    if http_code != 200 or not isinstance(status, dict):
        return "non_newapi_or_unreachable"
    if not any(k in status for k in ("system_name", "version", "quota_per_unit", "price", "email_verification", "turnstile_check", "register_enabled")):
        return "non_newapi_or_unreachable"
    reg = _flag(status.get("register_enabled"))
    pwd_reg = _flag(status.get("password_register_enabled"))
    if reg is False or pwd_reg is False:
        return "oauth_or_closed_reg"
    turnstile = _flag(status.get("turnstile_check"))
    if turnstile is True:
        return "turnstile_or_captcha"
    email_v = _flag(status.get("email_verification"))
    if email_v is True:
        return "email_only_no_turnstile"
    return "open_no_verify"


def audit_one_status(domain: str, ua: str, timeout: float) -> dict[str, Any]:
    """Read-only GET `/api/status` to inspect public registration flags (zero login, zero bypass)."""
    code, body, err = R._get(f"https://{domain}/api/status", ua, timeout)
    j = R._json(body) if body else None
    st = (j.get("data") if isinstance(j.get("data"), dict) else j) if isinstance(j, dict) else None
    gate = classify_gate(st, code)
    oauth = []
    if isinstance(st, dict):
        for k, lbl in (
            ("github_oauth", "GitHub"),
            ("linuxdo_oauth", "Linux.do"),
            ("telegram_oauth", "Telegram"),
            ("wechat_login", "WeChat"),
            ("oidc_enabled", "OIDC"),
            ("discord_oauth", "Discord"),
        ):
            if _flag(st.get(k)) is True:
                oauth.append(lbl)
    sn = str((st or {}).get("system_name") or "").strip()[:40] if isinstance(st, dict) else ""
    if sn.lower() in R._GENERIC_SITE_NAMES:
        sn = ""
    return {
        "domain": domain,
        "status_http": code,
        "status_error": err if code != 200 else None,
        "gate": gate,
        "site_name": sn or None,
        "version": str((st or {}).get("version") or "")[:32] or None if isinstance(st, dict) else None,
        "price": (st or {}).get("price") if isinstance(st, dict) else None,
        "register_enabled": _flag((st or {}).get("register_enabled")) if isinstance(st, dict) else None,
        "password_register_enabled": _flag((st or {}).get("password_register_enabled")) if isinstance(st, dict) else None,
        "email_verification": _flag((st or {}).get("email_verification")) if isinstance(st, dict) else None,
        "turnstile_check": _flag((st or {}).get("turnstile_check")) if isinstance(st, dict) else None,
        "oauth": oauth,
        "audited_at": R.now_iso(),
    }


def collect_401_domains(state: dict[str, Any]) -> list[str]:
    """Return sorted Stage 0 domains whose pricing endpoint returned HTTP 401 (login-gated)."""
    out = []
    for d, v in state.items():
        if v.get("last_success_at"):
            continue
        if v.get("last_pricing_http") == 401:
            out.append(d)
    return sorted(out)


def cmd_audit_closed(args: argparse.Namespace) -> None:
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    state = _load_json(R.STATE, {})
    targets = collect_401_domains(state)
    if args.limit > 0:
        targets = targets[: args.limit]
    print(f"audit-closed: read-only /api/status check on {len(targets)} HTTP-401 stations (workers={args.workers})", flush=True)
    t0 = time.time()
    results: dict[str, dict[str, Any]] = {}
    with R.nowait_pool(args.workers) as ex:
        futs = {ex.submit(audit_one_status, d, ua, args.timeout): d for d in targets}
        for i, fut in enumerate(R.safe_completed(futs, args.deadline), 1):
            d = futs[fut]
            try:
                results[d] = fut.result()
            except Exception as e:  # noqa: BLE001
                results[d] = {"domain": d, "status_http": None, "status_error": type(e).__name__, "gate": "non_newapi_or_unreachable", "oauth": [], "audited_at": R.now_iso()}
            if i % 100 == 0 or i == len(targets):
                print(f"  {i}/{len(targets)} ({time.time() - t0:.1f}s)", flush=True)
    counts = Counter(v["gate"] for v in results.values())
    doc = {
        "audited_at": R.now_iso(),
        "total": len(results),
        "gate_counts": dict(counts.most_common()),
        "stations": dict(sorted(results.items())),
    }
    AUDIT_FILE.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"audit-closed done in {time.time() - t0:.1f}s: {dict(counts.most_common())} -> {AUDIT_FILE}")


def build_ledger_rows(
    seeds: list[str],
    state: dict[str, Any],
    endpoints: dict[str, str],
    sources: dict[str, Any],
    intel: dict[str, Any],
    audit_map: dict[str, dict[str, Any]],
    auth_domains: set[str],
) -> list[dict[str, Any]]:
    """Build normalized maintenance rows across all public + closed + unverified stations."""
    rows: list[dict[str, Any]] = []
    all_doms = sorted(set(seeds) | set(state.keys()))
    for d in all_doms:
        st = state.get(d) or {}
        au = audit_map.get(d) or {}
        src_entry = sources.get(d) or {}
        n_src = sum(len(v) for k, v in src_entry.items() if isinstance(v, list))
        it = intel.get(d) or {}
        age_days = it.get("domain_age_days")
        has_public = bool(st.get("last_success_at"))
        code = st.get("last_pricing_http")
        sysn = st.get("last_system") or ("new-api" if has_public else "unknown")
        gw_ok = bool(st.get("last_gateway_ok"))

        if has_public:
            tier = "stage1_public"
            bucket = "public_pricing"
        elif code == 401:
            tier = "stage0_401_login"
            bucket = au.get("gate") or "401_unaudited"
        elif sysn == "sub2api":
            tier = "stage0_sub2api"
            bucket = "sub2api_no_plaza"
        elif sysn == "api-gateway":
            tier = "stage0_api_gateway"
            bucket = "custom_api_gateway"
        elif code == 403 or sysn == "waf-or-closed":
            tier = "stage0_waf_403"
            bucket = "waf_or_403"
        elif gw_ok:
            tier = "stage0_other_live"
            bucket = f"live_{sysn}"
        else:
            tier = "dead_or_unverified"
            bucket = str(st.get("last_error") or "unverified")[:40]

        name = au.get("site_name") or st.get("last_site_name") or ""
        if str(name).strip().lower() in R._GENERIC_SITE_NAMES:
            name = ""
        # Priority score for onboarding closed stations (external directory authority + domain age + ease of onboarding)
        prio = n_src * 10
        if isinstance(age_days, (int, float)) and age_days >= 365:
            prio += 8
        elif isinstance(age_days, (int, float)) and age_days >= 180:
            prio += 4
        if bucket == "open_no_verify":
            prio += 6
        elif bucket == "email_only_no_turnstile":
            prio += 4

        rows.append({
            "priority": prio,
            "tier": tier,
            "bucket": bucket,
            "domain": d,
            "site_name": name or d,
            "system": sysn,
            "http_status": "" if code is None else code,
            "auth_configured": "yes" if d in auth_domains else "no",
            "register_enabled": "" if au.get("register_enabled") is None else ("yes" if au["register_enabled"] else "no"),
            "email_verify": "" if au.get("email_verification") is None else ("yes" if au["email_verification"] else "no"),
            "turnstile": "" if au.get("turnstile_check") is None else ("yes" if au["turnstile_check"] else "no"),
            "oauth": ",".join(au.get("oauth") or []),
            "sources_count": n_src,
            "domain_age_days": "" if age_days is None else int(age_days),
            "pricing_url": endpoints.get(d) or (f"https://{d}/api/pricing" if has_public else ""),
            "gateway_url": st.get("last_gateway_url") or "",
            "last_success_at": st.get("last_success_at") or "",
            "last_attempt_at": st.get("last_attempt_at") or "",
        })
    rows.sort(key=lambda r: (r["tier"], -r["priority"], r["domain"]))
    return rows


def cmd_export(args: argparse.Namespace) -> None:
    seeds = R.read_seeds()
    state = _load_json(R.STATE, {})
    endpoints = R.load_endpoints()
    sources = _load_json(SOURCES_FILE, {})
    intel = _load_json(INTEL_FILE, {})
    audit_doc = _load_json(AUDIT_FILE, {})
    audit_map = audit_doc.get("stations") or {}
    auth_domains = set(R.load_auth_targets().keys())

    rows = build_ledger_rows(seeds, state, endpoints, sources, intel, audit_map, auth_domains)
    OPS_DIR.mkdir(parents=True, exist_ok=True)
    csv_path = OPS_DIR / "station-ledger.csv"
    cols = [
        "priority", "tier", "bucket", "domain", "site_name", "system", "http_status",
        "auth_configured", "register_enabled", "email_verify", "turnstile", "oauth",
        "sources_count", "domain_age_days", "pricing_url", "gateway_url",
        "last_success_at", "last_attempt_at",
    ]
    with csv_path.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=cols)
        w.writeheader()
        w.writerows(rows)

    tier_cnt = Counter(r["tier"] for r in rows)
    bucket_401 = Counter(r["bucket"] for r in rows if r["tier"] == "stage0_401_login")
    summary = {
        "exported_at": R.now_iso(),
        "total_tracked": len(rows),
        "auth_configured_count": len(auth_domains),
        "tier_counts": dict(tier_cnt.most_common()),
        "login_401_buckets": dict(bucket_401.most_common()),
        "csv_path": str(csv_path),
    }
    sum_path = OPS_DIR / "station-ledger-summary.json"
    sum_path.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


def cmd_verify_auth(args: argparse.Namespace) -> None:
    """Verify every domain configured in `data/auth-targets.local.json` or `RELAY_AUTH_TARGETS_JSON`."""
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    targets = R.load_auth_targets()
    if not targets:
        print("verify-auth: no targets configured in data/auth-targets.local.json or RELAY_AUTH_TARGETS_JSON")
        return
    for dom, auth in sorted(targets.items()):
        res = R.fetch_one(dom, ua, args.timeout, auth=auth)
        ok = res.get("pricing") is not None
        n_models = len((res.get("pricing") or {}).get("data") or []) if ok else 0
        print(f"  {dom}: ok={ok} http={res.get('pricing_http')} system={res.get('system')} models={n_models} err={res.get('pricing_error')}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    au = sub.add_parser("audit-closed")
    au.add_argument("--workers", type=int, default=96)
    au.add_argument("--timeout", type=float, default=5.0)
    au.add_argument("--deadline", type=float, default=300.0)
    au.add_argument("--limit", type=int, default=0)
    au.set_defaults(func=cmd_audit_closed)

    ex = sub.add_parser("export")
    ex.set_defaults(func=cmd_export)

    va = sub.add_parser("verify-auth")
    va.add_argument("--timeout", type=float, default=10.0)
    va.set_defaults(func=cmd_verify_auth)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
