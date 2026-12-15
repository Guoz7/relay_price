"""Offline bridge. No network, login, server writes or plaintext vault staging.

--export-sanitized-inventory PATH exports metadata only (all statuses by default).
--export-vault-bundle PATH encrypts LOGGED_IN accounts using the v2 web format.
By default unsafe hostnames or mismatched bindings abort export. Use
--valid-hosts-only for an explicitly limited export with exclusion counts.
The output still passes the same secret scan. Presence flags are not validity checks.
Supply a passphrase interactively or through --password-stdin, never on argv.
Each local part is one independent Worker payload. A sync PUT replaces the entire
remote vault: never PUT parts sequentially. Existing accounts need their exact
vault salt and password. This tool never uploads or replaces an account.
--l1-source data/postlogin-l1.json rebuilds the index and buckets offline.
"""
from __future__ import annotations

import argparse
import base64
from contextlib import closing
from datetime import datetime
import getpass
import hashlib
import json
from pathlib import Path
import re
import secrets
import sqlite3
import sys

import collect_postlogin_telemetry as telemetry

MIGRATION = telemetry.ROOT / "v2/apps/worker/migrations/0003_user_vault.sql"
MAX_CIPHER = 480_000  # apps/worker/src/routes/auth.ts, base64 characters
MAX_SITES = 500
SECRET_RE = telemetry.SECRET_RE


def station_rows(conn, fields, domains, logged_in):
    conditions, params = [], []
    if domains is not None:
        conditions.append("domain IN (SELECT value FROM json_each(?))")
        params.append(json.dumps(sorted(domains)))
    if logged_in:
        conditions.append("status = 'LOGGED_IN'")
    where = " WHERE " + " AND ".join(conditions) if conditions else ""
    return conn.execute(f"SELECT {fields} FROM stations{where} ORDER BY domain", params)


def inventory(conn, domains=None, logged_in=False, *, valid_hosts_only=False):
    # Presence flags are calculated inside SQLite. No account secret is selected.
    fields = """
        domain, system_type, status, models_count, groups_count, updated_at,
        length(trim(coalesce(api_key, ''))) > 0 AS has_api_key,
        length(trim(coalesce(access_token, ''))) > 0 AS has_access_token,
        CASE WHEN json_valid(cookies_json) THEN
          EXISTS(SELECT 1 FROM json_each(cookies_json) c WHERE
            CASE WHEN json_type(cookies_json)='object' THEN c.type='text' AND length(c.value)>0
                 WHEN c.type='object' THEN length(json_extract(c.value,'$.name'))>0 AND
                                           length(json_extract(c.value,'$.value'))>0
            END)
        ELSE 0 END AS has_session_cookies"""
    rows, excluded = [], 0
    for row in station_rows(conn, fields, domains, logged_in):
        item = dict(row)
        if not telemetry.valid_host(item["domain"]):
            if valid_hosts_only:
                excluded += 1
                continue
            raise ValueError("unsafe inventory domain")
        for key in ("has_api_key", "has_access_token", "has_session_cookies"):
            item[key] = bool(item[key])
        for key in ("models_count", "groups_count"):
            if item[key] is not None and type(item[key]) is not int:
                raise ValueError("invalid count")
        for key in ("system_type", "status"):
            if not re.fullmatch(r"[A-Za-z0-9_-]{0,47}", item[key] or ""):
                raise ValueError("invalid classification")
        if item["updated_at"]:
            datetime.fromisoformat(item["updated_at"])
        rows.append(item)
    return telemetry.checked_json({"count": len(rows), "invalid_hosts": excluded, "stations": rows})


def check_schema(migration=MIGRATION):
    # Execute the actual migration on a disposable DB. Never open the production D1.
    with closing(sqlite3.connect(":memory:")) as conn:
        conn.executescript(migration.read_text(encoding="utf-8"))
        columns = {r[1]: r[2] for r in conn.execute("PRAGMA table_info(user_accounts)")}
        required = {"vault_salt": "TEXT", "vault_cipher": "TEXT", "vault_iv": "TEXT",
                    "vault_version": "INTEGER", "site_count": "INTEGER"}
        if not required.items() <= columns.items():
            raise ValueError("incompatible vault schema")


def entries(conn, domains=None, *, exclusions=None):
    fields = "domain, origin, updated_at, api_key, username, email, password"
    for row in station_rows(conn, fields, domains, True):
        domain = row["domain"]
        origin = f"https://{domain}"
        if not telemetry.exact_origin(dict(row)):
            if exclusions is not None:
                exclusions["unsafe_bindings"] += 1
                continue
            raise ValueError("unsafe account binding")
        # VaultEntry in apps/web/src/lib/store.ts. Session tokens and cookies stay local.
        yield {"domain": domain, "name": domain, "baseUrl": origin, "note": "",
               "status": "registered", "savedAt": row["updated_at"] or "",
               "accountUsername": row["username"] or "", "accountEmail": row["email"] or "",
               "accountSecret": row["password"] or "", "apiKey": row["api_key"] or ""}


def plaintext_parts(records):
    prefix, suffix = b'{"v":2,"unifiedProfile":{},"entries":[', b']}'
    limit = MAX_CIPHER // 4 * 3 - 16 - len(prefix) - len(suffix)  # GCM authentication tag
    chunk, size = [], 0
    for entry in records:
        data = json.dumps(entry, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
        if len(data) > limit:
            raise ValueError("one entry exceeds Worker limit")
        if len(chunk) == MAX_SITES or size + len(data) + bool(chunk) > limit:
            yield prefix + b",".join(chunk) + suffix, len(chunk)
            chunk, size = [], 0
        size += len(data) + bool(chunk)
        chunk.append(data)
    if chunk:
        yield prefix + b",".join(chunk) + suffix, len(chunk)


def encrypted_bundle(records, password, salt=None):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    check_schema()
    if not password or not password.strip():
        raise ValueError("missing password")
    salt = secrets.token_hex(16) if salt is None else salt
    if not re.fullmatch(r"[0-9a-fA-F]{16,128}", salt):
        raise ValueError("invalid salt")
    key = hashlib.pbkdf2_hmac("sha256", password.encode(), ("rp_vault_v1:" + salt).encode(), 120_000, 32)
    aes = AESGCM(key)
    parts = []
    for plain, count in plaintext_parts(records):
        iv = secrets.token_bytes(12)
        cipher = aes.encrypt(iv, plain, None)
        if aes.decrypt(iv, cipher, None) != plain:
            raise ValueError("vault roundtrip failed")
        parts.append({"vaultCipher": base64.b64encode(cipher).decode(),
                      "vaultIv": base64.b64encode(iv).decode(), "siteCount": count})
    if not parts:
        raise ValueError("empty vault")
    return {"format": "relay_vault_v1", "vaultSalt": salt, "parts": parts}


def read_password(stdin):
    if stdin:
        return sys.stdin.readline().rstrip("\r\n")
    if not sys.stdin.isatty():
        raise ValueError("no interactive console")
    password = getpass.getpass("Vault passphrase: ")
    if getpass.getpass("Confirm passphrase: ") != password:
        raise ValueError("passphrases differ")
    return password


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vault-db", type=Path, default=telemetry.VAULT)
    parser.add_argument("--targets", help="optional comma-separated domains or file")
    parser.add_argument("--logged-in-only", action="store_true", help="limit inventory to LOGGED_IN")
    parser.add_argument("--valid-hosts-only", action="store_true",
                        help="scope inventory to valid hosts and vault to exact HTTPS bindings, count exclusions")
    parser.add_argument("--export-sanitized-inventory", type=Path)
    parser.add_argument("--export-vault-bundle", type=Path)
    parser.add_argument("--password-stdin", action="store_true")
    parser.add_argument("--vault-salt", help="existing web vault salt in hex, otherwise random")
    parser.add_argument("--l1-source", type=Path)
    parser.add_argument("--shard-dir", type=Path)
    parser.add_argument("--dry-run", action="store_true", help="validate without writing or prompting")
    args = parser.parse_args()
    try:
        domains = telemetry.targets(args.targets) if args.targets else None
        files, replace, counts = {}, set(), {}
        if args.l1_source:
            public = args.l1_source
            shard_dir = args.shard_dir or public.with_name(public.stem + "-shards")
            if not public.is_file():
                raise ValueError("missing source")
            files = telemetry.l1_files({}, public, shard_dir, merge=True)
            del files[public]
            replace = set(files)
            counts["shards"] = 64
        if args.export_sanitized_inventory or args.export_vault_bundle:
            # Never hold a SQLite read transaction open at an interactive prompt.
            password = read_password(args.password_stdin) if args.export_vault_bundle and not args.dry_run else None
            with telemetry.open_vault(args.vault_db) as conn:
                conn.execute("BEGIN")
                if dest := args.export_sanitized_inventory:
                    if dest in files:
                        raise ValueError("conflicting destinations")
                    files[dest] = inventory(conn, domains, args.logged_in_only, valid_hosts_only=args.valid_hosts_only)
                    summary = json.loads(files[dest])
                    counts.update(inventory=summary["count"], invalid_hosts=summary["invalid_hosts"])
                if dest := args.export_vault_bundle:
                    if dest in files:
                        raise ValueError("conflicting destinations")
                    counts["unsafe_bindings"] = 0
                    records = entries(conn, domains, exclusions=counts if args.valid_hosts_only else None)
                    if args.dry_run:
                        check_schema()
                        sizes = [n for _, n in plaintext_parts(records)]
                    else:
                        bundle = encrypted_bundle(records, password, args.vault_salt)
                        files[dest] = json.dumps(bundle, separators=(",", ":"))
                        sizes = [part["siteCount"] for part in bundle["parts"]]
                    if not sizes:
                        raise ValueError("empty vault")
                    counts.update(parts=len(sizes), accounts=sum(sizes))
        if not counts or any(p.resolve() == args.vault_db.resolve() for p in files):
            raise ValueError("bad destinations")
        if not args.dry_run:
            telemetry.write_files(files, replace)
        print("dry_run=" + str(args.dry_run), *(f"{k}={v}" for k, v in counts.items()))
    except Exception:
        parser.exit(2, "Offline export stopped. Check source, scope, origin, redaction, schema and destinations.\n")


if __name__ == "__main__":
    main()
