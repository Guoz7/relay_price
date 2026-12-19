#!/usr/bin/env python3
"""Safe zero-CAPTCHA, zero-email-verification bulk test-account registration & console verification.

Iterates top candidate stations across all 49 procurement projects, probes `/api/status`,
and ONLY registers/logs into stations where:
  - `turnstile_check` is explicitly false/absent AND no captcha prompt is returned
  - `email_verification` is false/absent
  - `register_enabled` and `password_register_enabled` are not false
  - Not already failing in local vault

Strictly obeys safety rules: NEVER solves, clicks, or bypasses any CAPTCHA or Turnstile!
Saves working credentials strictly into external `procurement-runs/vault-local.json` (never in repo).
"""
from __future__ import annotations

import concurrent.futures
import json
import sys
from collections import Counter
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))

import build_procurement_catalog as BPC  # noqa: E402

RUNS_ROOT = ROOT.parent / "procurement-runs"
VAULT_PATH = RUNS_ROOT / "vault-local.json"
CATALOG_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "procurement-catalog.json"


def main() -> None:
    cat = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    vault = json.loads(VAULT_PATH.read_text(encoding="utf-8")) if VAULT_PATH.is_file() else {"accounts": {}}
    accts: dict[str, Any] = vault.setdefault("accounts", {})

    freq: Counter[str] = Counter()
    for p in cat.get("projects") or []:
        for idx, r in enumerate(p.get("rows") or []):
            if idx < 18:
                dom = str(r.get("domain") or "").strip().lower()
                if dom:
                    freq[dom] += (18 - idx)

    # Probe existing vault accounts + top 120 most important candidate domains
    prioritized = [dom for dom, _ in freq.most_common(140)]
    targets: list[tuple[str, dict[str, Any] | None, bool]] = []
    seen: set[str] = set()
    for d in list(accts.keys()) + prioritized:
        dl = d.strip().lower()
        if not dl or dl in seen:
            continue
        seen.add(dl)
        targets.append((dl, accts.get(dl), dl not in accts))

    targets = targets[:160]
    print(f"[AUTO-REG] Safely probing & registering eligible zero-CAPTCHA stations across {len(targets)} targets...", flush=True)

    stats: Counter[str] = Counter()
    new_creds = 0
    verified_domains: list[tuple[str, float, int, bool]] = []

    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
        futs = {
            pool.submit(BPC._probe_single_station_post_login, dom, cred, allow_auto): (dom, cred is not None)
            for dom, cred, allow_auto in targets
        }
        for fut in concurrent.futures.as_completed(futs):
            dom, had_cred = futs[fut]
            try:
                res = fut.result()
            except Exception as exc:
                stats["error"] += 1
                continue

            if res.get("login_ok"):
                if res.get("new_cred"):
                    accts[dom] = res["new_cred"]
                    new_creds += 1
                    stats["newly_registered"] += 1
                elif had_cred:
                    accts[dom]["status"] = "logged_in"
                    stats["existing_vault_verified"] += 1
                else:
                    stats["verified"] += 1
                verified_domains.append((dom, float(res.get("wallet_rate") or 1.0), len(res.get("pr_items") or []), bool(res.get("token_created"))))
            else:
                reason = str(res.get("skip_reason") or "unknown")
                if "captcha" in reason:
                    stats["captcha_or_turnstile_skipped"] += 1
                elif "no_session_or_gated" in reason:
                    stats["email_verify_or_oauth_gated"] += 1
                elif "auto_reg_declined" in reason:
                    stats["reg_declined"] += 1
                elif "unreachable" in reason:
                    stats["unreachable_or_cf_blocked"] += 1
                else:
                    stats[reason.split(":")[0]] += 1

    VAULT_PATH.write_text(json.dumps(vault, ensure_ascii=False, indent=2), encoding="utf-8")

    # Fast-enrich procurement-catalog.json in place with newly logged-in rate/key status
    verified_map = {dom: (rate, mcnt, key_ok) for dom, rate, mcnt, key_ok in verified_domains}
    updated_rows = 0
    for p in cat.get("projects") or []:
        for r in p.get("rows") or []:
            dl = str(r.get("domain") or "").strip().lower()
            if dl in verified_map:
                rate, _, key_ok = verified_map[dl]
                if not r.get("loggedIn"):
                    r["loggedIn"] = True
                    r["rateGrade"] = "L-A"
                    r["walletRate"] = rate
                    if key_ok:
                        r["testKeyReady"] = True
                        r["testKeyGroup"] = r.get("testKeyGroup") or "default"
                    old_note = str(r.get("verifiedNote") or "").strip()
                    rate_tag = f"已建号并登录核实汇率 ¥{rate}=$1"
                    r["verifiedNote"] = f"{rate_tag} · {old_note}" if old_note and rate_tag not in old_note else rate_tag
                    updated_rows += 1

    CATALOG_PATH.write_text(json.dumps(cat, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    print("\n=== ZERO-CAPTCHA AUTO-REGISTRATION SUMMARY ===")
    for k, v in sorted(stats.items()):
        print(f"  {k:32s}: {v}")
    print(f"  TOTAL WORKING VAULT ACCOUNTS    : {len([a for a in accts.values() if isinstance(a, dict) and a.get('username')])}")
    print(f"  NEWLY REGISTERED THIS PASS      : {new_creds}")
    print(f"  CATALOG ROWS MARKED LOGGED-IN   : {updated_rows}")
    print("\nSample newly verified stations:")
    for dom, rate, mcnt, key_ok in sorted(verified_domains)[:30]:
        print(f"  - {dom:26s} | rate=¥{rate} | models={mcnt:4d} | key={key_ok}")


if __name__ == "__main__":
    main()
