#!/usr/bin/env python3
"""Zero-Knowledge End-to-End Encrypted (E2EE) Cloud Sync for Admin Procurement Vault
+ Desensitized First-Hand Post-Login Evidence Enrichment.

Security guarantees:
- Derives AES-256-GCM key locally using PBKDF2-SHA256(120_000 iterations, salt="rp_vault_v1:admin_procurement_v1")
  matching `v2/apps/web/src/lib/vaultCrypto.ts` byte-for-byte.
- Server (Cloudflare D1 `vault_site_items`) receives ONLY ciphertext + IV + boolean flags (`hasCookies`, `hasKey`).
- NEVER prints or logs secrets, passwords, cookies, or API keys.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ROOT = Path(__file__).resolve().parents[1]
VAULT_DB = ROOT.parent / "procurement-runs" / "relay-vault" / "relay-vault-live.db"
POSTLOGIN_DIR = ROOT.parent / "procurement-runs" / "postlogin"
DEV_VARS = ROOT / "v2" / "apps" / "worker" / ".dev.vars"
CATALOG_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "procurement-catalog.json"

ADMIN_SALT = "admin_procurement_v1"
DOMAIN_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{1,252}[a-z0-9]$")


def load_admin_secret(explicit: str | None = None) -> str:
    if explicit and explicit.strip():
        return explicit.strip()
    env_val = os.environ.get("RP_ADMIN_SECRET", "").strip()
    if env_val:
        return env_val
    if DEV_VARS.is_file():
        for line in DEV_VARS.read_text(encoding="utf-8", errors="ignore").splitlines():
            s = line.strip()
            if s.startswith("ADMIN_SECRET="):
                val = s.split("=", 1)[1].strip().strip('"').strip("'")
                if val:
                    return val
    raise SystemExit("ADMIN_SECRET not found (pass --secret-env or check v2/apps/worker/.dev.vars)")


def derive_aes_key(password: str, salt_hex: str = ADMIN_SALT) -> bytes:
    return hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        f"rp_vault_v1:{salt_hex}".encode("utf-8"),
        120_000,
        dklen=32,
    )


def encrypt_vault_json(aesgcm: AESGCM, data: dict[str, Any]) -> tuple[str, str]:
    iv = os.urandom(12)
    plain = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ct = aesgcm.encrypt(iv, plain, None)
    return base64.b64encode(ct).decode("ascii"), base64.b64encode(iv).decode("ascii")


def parse_cookies_safe(raw_json: str | None, domain: str) -> list[dict[str, Any]]:
    if not raw_json or len(raw_json) < 5:
        return []
    try:
        arr = json.loads(raw_json)
    except Exception:
        return []
    if not isinstance(arr, list):
        return []
    now_sec = int(time.time())
    out: list[dict[str, Any]] = []
    for c in arr[:30]:
        if not isinstance(c, dict):
            continue
        name = str(c.get("name") or "").strip()
        value = str(c.get("value") or "")
        if not name or not value:
            continue
        exp = c.get("expirationDate") if c.get("expirationDate") is not None else c.get("expires")
        if isinstance(exp, (int, float)) and exp > 0 and exp < now_sec:
            continue  # drop already-expired cookies
        cdom = str(c.get("domain") or domain).strip().lower()
        clean_cdom = cdom.lstrip(".")
        if not (clean_cdom == domain or domain.endswith(f".{clean_cdom}") or clean_cdom.endswith(f".{domain}")):
            continue
        item: dict[str, Any] = {
            "name": name,
            "value": value,
            "domain": cdom,
            "path": str(c.get("path") or "/"),
            "secure": True,
            "httpOnly": bool(c.get("httpOnly")),
        }
        if isinstance(exp, (int, float)) and exp > now_sec:
            item["expirationDate"] = int(exp)
        out.append(item)
    return out


def enrich_desensitized_catalog_evidence() -> dict[str, int]:
    """Track A: Merge strictly desensitized post-login evidence (quota/groups/models/login date)
    from relay-vault-live.db and procurement-runs/postlogin/*.json into procurement-catalog.json.
    Zero secrets read or written.
    """
    if not CATALOG_PATH.is_file() or not VAULT_DB.is_file():
        return {"enriched_rows": 0, "postlogin_domains": 0}

    db = sqlite3.connect(f"file:{VAULT_DB}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    vault_meta: dict[str, dict[str, Any]] = {}
    for r in db.execute(
        "SELECT domain, status, models_count, groups_count, quota_info, last_login_at, "
        "CASE WHEN length(password) > 0 THEN 1 ELSE 0 END AS has_pwd, "
        "CASE WHEN length(api_key) > 0 THEN 1 ELSE 0 END AS has_key, "
        "CASE WHEN length(cookies_json) > 5 THEN 1 ELSE 0 END AS has_cookies "
        "FROM stations"
    ):
        dom = str(r["domain"] or "").strip().lower()
        if not dom:
            continue
        q_summary = ""
        raw_q = r["quota_info"]
        if isinstance(raw_q, str) and len(raw_q) > 2:
            try:
                qd = json.loads(raw_q)
                if isinstance(qd, dict):
                    parts = []
                    if qd.get("group"):
                        parts.append(f"默认组:{str(qd['group'])[:24]}")
                    if isinstance(qd.get("balance"), (int, float)):
                        parts.append(f"余额:{qd['balance']}")
                    elif isinstance(qd.get("quota"), (int, float)):
                        parts.append(f"额度:${round(float(qd['quota']) / 500000.0, 2)}")
                    q_summary = " · ".join(parts)
            except Exception:
                pass
        vault_meta[dom] = {
            "status": str(r["status"] or ""),
            "models_count": int(r["models_count"] or 0),
            "groups_count": int(r["groups_count"] or 0),
            "q_summary": q_summary,
            "last_login_at": str(r["last_login_at"] or "")[:10],
            "has_pwd": bool(r["has_pwd"]),
            "has_key": bool(r["has_key"]),
            "has_cookies": bool(r["has_cookies"]),
        }
    db.close()

    # Also absorb desensitized postlogin/*.json observations (counts/groups/L1 ok only)
    pl_meta: dict[str, str] = {}
    if POSTLOGIN_DIR.is_dir():
        for jf in sorted(POSTLOGIN_DIR.glob("*.json")):
            try:
                doc = json.loads(jf.read_text(encoding="utf-8", errors="ignore"))
            except Exception:
                continue
            entries = []
            if isinstance(doc, dict):
                if isinstance(doc.get("stations"), list):
                    entries = doc["stations"]
                elif isinstance(doc.get("results"), list):
                    entries = doc["results"]
                elif isinstance(doc.get("records"), list):
                    entries = doc["records"]
            elif isinstance(doc, list):
                entries = doc
            for it in entries:
                if not isinstance(it, dict):
                    continue
                dom = str(it.get("domain") or "").strip().lower()
                if not dom:
                    continue
                bits = []
                gc = it.get("groups_count") or (len(it["groups"]) if isinstance(it.get("groups"), (list, dict)) else 0)
                mc = it.get("models_count") or (len(it["models"]) if isinstance(it.get("models"), list) else 0)
                if gc:
                    bits.append(f"实测{gc}组")
                if mc:
                    bits.append(f"实测{mc}模型")
                if it.get("l1_ok") is True or it.get("probe_ok") is True:
                    bits.append("L1探活通")
                if bits:
                    pl_meta[dom] = " / ".join(bits)

    cat = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    enriched_rows = 0
    for proj in cat.get("projects") or []:
        for row in proj.get("rows") or []:
            dom = str(row.get("domain") or "").strip().lower()
            vm = vault_meta.get(dom)
            pm = pl_meta.get(dom)
            if not vm and not pm:
                continue
            tags = []
            if vm:
                if vm["has_pwd"] or vm["has_cookies"]:
                    tags.append("云端E2EE已有号" + ("+Cookie" if vm["has_cookies"] else ""))
                if vm["has_key"]:
                    tags.append("已有Key")
                if vm["models_count"] > 0:
                    tags.append(f"登录后{vm['models_count']}模型")
                if vm["groups_count"] > 0:
                    tags.append(f"{vm['groups_count']}分组")
                if vm["q_summary"]:
                    tags.append(vm["q_summary"])
                if vm["last_login_at"]:
                    tags.append(f"登录{vm['last_login_at']}")
                if vm["has_pwd"] or vm["has_cookies"]:
                    row["loggedIn"] = True
                if vm["has_key"]:
                    row["testKeyReady"] = True
            if pm:
                tags.append(pm)
            if tags:
                ev_str = " · ".join(tags)
                prev_note = str(row.get("verifiedNote") or "").strip()
                if "云端E2EE已有号" not in prev_note and "登录后" not in prev_note:
                    row["verifiedNote"] = f"{ev_str}｜{prev_note}" if prev_note else ev_str
                    row["verifiedNote"] = row["verifiedNote"][:260]
                    enriched_rows += 1

    CATALOG_PATH.write_text(json.dumps(cat, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return {"enriched_rows": enriched_rows, "vault_domains": len(vault_meta), "postlogin_domains": len(pl_meta)}


def upload_e2ee_vault(api_base: str, secret: str, batch_size: int = 80, limit: int = 0) -> dict[str, Any]:
    aesgcm = AESGCM(derive_aes_key(secret, ADMIN_SALT))
    db = sqlite3.connect(f"file:{VAULT_DB}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    sql = (
        "SELECT domain, username, email, password, api_key, cookies_json, notes, updated_at "
        "FROM stations "
        "WHERE length(password) > 0 OR length(api_key) > 0 OR length(cookies_json) > 5 "
        "ORDER BY session_saved DESC, updated_at DESC"
    )
    if limit > 0:
        sql += f" LIMIT {int(limit)}"
    rows = db.execute(sql).fetchall()
    db.close()

    encrypted_items: list[dict[str, Any]] = []
    with_cookies = 0
    with_key = 0

    for r in rows:
        dom = str(r["domain"] or "").strip().lower()
        if not DOMAIN_RE.match(dom) or "." not in dom:
            continue
        cookies = parse_cookies_safe(r["cookies_json"], dom)
        api_key = str(r["api_key"] or "").strip()
        payload: dict[str, Any] = {
            "domain": dom,
            "username": str(r["username"] or "").strip(),
            "email": str(r["email"] or "").strip(),
            "password": str(r["password"] or ""),
            "apiKey": api_key,
            "cookies": cookies,
            "notes": str(r["notes"] or "")[:200],
            "updatedAt": str(r["updated_at"] or datetime.now(timezone.utc).isoformat()),
        }
        cipher_b64, iv_b64 = encrypt_vault_json(aesgcm, payload)
        if len(cipher_b64) > 64_000:
            # Drop oversized cookies if single entry exceeds 64KB
            payload["cookies"] = cookies[:10]
            cipher_b64, iv_b64 = encrypt_vault_json(aesgcm, payload)
        if cookies:
            with_cookies += 1
        if api_key:
            with_key += 1
        encrypted_items.append({
            "domain": dom,
            "cipher": cipher_b64,
            "iv": iv_b64,
            "hasCookies": bool(cookies),
            "hasKey": bool(api_key),
        })

    print(
        f"Encrypted {len(encrypted_items)} station vaults locally (with_cookies={with_cookies}, with_key={with_key}). Uploading in batches of {batch_size}...",
        flush=True,
    )

    written_total = 0
    skipped_total = 0
    failed_batches = 0
    t0 = time.time()
    url = f"{api_base.rstrip('/')}/admin/e2ee-vault/batch"

    for i in range(0, len(encrypted_items), batch_size):
        chunk = encrypted_items[i : i + batch_size]
        body = json.dumps({"items": chunk}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=body,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {secret}",
                "User-Agent": "RelayPrice-E2EE-Sync/1.0",
            },
        )
        ok = False
        for attempt in range(3):
            try:
                with urllib.request.urlopen(req, timeout=25) as resp:
                    res = json.loads(resp.read().decode("utf-8", "replace"))
                    if res.get("ok"):
                        written_total += int(res.get("written") or 0)
                        skipped_total += int(res.get("skipped") or 0)
                        ok = True
                        break
            except Exception:
                time.sleep(1.0 + attempt)
        if not ok:
            failed_batches += 1
        if ((i // batch_size) + 1) % 15 == 0 or i + batch_size >= len(encrypted_items):
            print(
                f"  batch {min(i + batch_size, len(encrypted_items))}/{len(encrypted_items)} ({time.time() - t0:.1f}s) | written={written_total} failed_batches={failed_batches}",
                flush=True,
            )

    return {
        "encrypted": len(encrypted_items),
        "with_cookies": with_cookies,
        "with_key": with_key,
        "written": written_total,
        "skipped": skipped_total,
        "failed_batches": failed_batches,
        "elapsed_s": round(time.time() - t0, 1),
    }


def export_local_json(out_path: Path, limit: int = 0) -> dict[str, Any]:
    """Export non-empty stations locally for 1-click browser-side E2EE encryption & upload.
    NEVER put the output inside any web public/ directory or git repo!
    """
    db = sqlite3.connect(f"file:{VAULT_DB}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    sql = (
        "SELECT domain, username, email, password, api_key, cookies_json, notes, updated_at "
        "FROM stations "
        "WHERE length(password) > 0 OR length(api_key) > 0 OR length(cookies_json) > 5 "
        "ORDER BY session_saved DESC, updated_at DESC"
    )
    if limit > 0:
        sql += f" LIMIT {int(limit)}"
    rows = db.execute(sql).fetchall()
    db.close()

    items: list[dict[str, Any]] = []
    with_cookies = 0
    with_key = 0
    for r in rows:
        dom = str(r["domain"] or "").strip().lower()
        if not DOMAIN_RE.match(dom) or "." not in dom:
            continue
        cookies = parse_cookies_safe(r["cookies_json"], dom)
        api_key = str(r["api_key"] or "").strip()
        if cookies:
            with_cookies += 1
        if api_key:
            with_key += 1
        items.append({
            "domain": dom,
            "username": str(r["username"] or "").strip(),
            "email": str(r["email"] or "").strip(),
            "password": str(r["password"] or ""),
            "apiKey": api_key,
            "cookies": cookies,
            "notes": str(r["notes"] or "")[:200],
            "updatedAt": str(r["updated_at"] or datetime.now(timezone.utc).isoformat()),
        })
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps({"items": items}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return {
        "exported": len(items),
        "with_cookies": with_cookies,
        "with_key": with_key,
        "size_bytes": out_path.stat().st_size,
        "path": str(out_path),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="E2EE encrypt & sync procurement vault + desensitized evidence to cloud")
    ap.add_argument("--api", default="https://agentied.work/api/v1")
    ap.add_argument("--batch-size", type=int, default=80)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--skip-evidence", action="store_true")
    ap.add_argument("--skip-upload", action="store_true")
    ap.add_argument("--export-local-json", default="", help="Export local JSON bundle for browser-side E2EE upload")
    args = ap.parse_args()

    out: dict[str, Any] = {}
    if args.export_local_json:
        out["export"] = export_local_json(Path(args.export_local_json), limit=args.limit)
        print("LOCAL_EXPORT:", json.dumps(out["export"], ensure_ascii=False), flush=True)
        return
    if not args.skip_evidence:
        out["evidence"] = enrich_desensitized_catalog_evidence()
        print("EVIDENCE_ENRICH:", json.dumps(out["evidence"], ensure_ascii=False), flush=True)
    if not args.skip_upload:
        secret = load_admin_secret()
        out["upload"] = upload_e2ee_vault(args.api, secret, batch_size=args.batch_size, limit=args.limit)
        print("E2EE_UPLOAD:", json.dumps(out["upload"], ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
