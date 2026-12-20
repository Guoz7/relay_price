"""Offline vault, browser interoperability and incremental publication regressions."""
from contextlib import redirect_stderr, redirect_stdout
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import collect_postlogin_telemetry as C
import sync_vault_and_l1_shards as S

_HAS_CRYPTOGRAPHY = importlib.util.find_spec("cryptography") is not None


def _node_supports_strip_types() -> bool:
    if not shutil.which("node"):
        return False
    try:
        r = subprocess.run(
            ["node", "--experimental-strip-types", "-e", "const x: number = 1;"],
            capture_output=True,
            timeout=10,
        )
        return r.returncode == 0
    except Exception:
        return False


class SyncTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.db = self.root / "fixture.db"
        self.private = uuid4().hex
        self.key = "sk-" + uuid4().hex
        self.cookie = uuid4().hex
        self.password = uuid4().hex
        self.email = "fixture@example.test"
        self.domains = {"a.test", "b.test", "c.test", "d.test", "e.test"}
        con = sqlite3.connect(self.db)
        con.execute("""CREATE TABLE stations(domain, origin, system_type, status, user_id, access_token,
                    cookies_json, api_key, username, email, password, models_count, groups_count, updated_at)""")
        for domain, system, status, token, cookies in [
            ("a.test", "sub2api", "LOGGED_IN", self.private, "not-json"),
            ("b.test", "new-api", "LOGGED_IN", "", json.dumps([{"name": "session", "value": self.cookie}])),
            ("c.test", "new-api", "LOGGED_IN", self.key, "[]"),
            ("d.test", "sub2api", "LOGIN_FAILED", self.private, "{}"),
            ("e.test", "sub2api", "LOGGED_IN", "eyJ0.e30.invalid", "[]"),
        ]:
            con.execute("INSERT INTO stations VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (domain, "https://" + domain, system, status, "7", token, cookies,
                         self.key, "fixture", self.email, self.password, 3, 1, "2026-12-01T00:00:00Z"))
        con.execute("UPDATE stations SET origin='https://other.test' WHERE domain='e.test'")
        con.commit()
        con.close()

    def cli(self, module, *args, fail=False, stdin=""):
        out = io.StringIO()
        with patch.object(sys, "argv", ["test", "--vault-db", str(self.db), *map(str, args)]), \
                patch.object(sys, "stdin", io.StringIO(stdin)), redirect_stdout(out), redirect_stderr(out):
            if fail:
                with self.assertRaises(SystemExit) as exc:
                    module.main()
                self.assertEqual(exc.exception.code, 2)
            else:
                module.main()
        self.no_secrets(out.getvalue())
        return out.getvalue()

    def no_secrets(self, text):
        for value in (self.private, self.key, self.cookie, self.password, self.email):
            self.assertFalse(value in text)

    def test_live_scope_no_login_no_fallback(self):
        before = self.db.read_bytes()
        rows = C.accounts(self.db, None, self.domains, strict=True)
        self.assertEqual([r["domain"] for r in rows], ["a.test", "b.test"])
        self.assertIn("Authorization", C.headers_for(rows[0], "a.test"))
        self.assertEqual(C.headers_for(rows[1], "b.test")["New-Api-User"], "7")
        with patch.object(C, "collect") as collect:
            text = self.cli(C, "--targets", ",".join(self.domains), "--dry-run")
            collect.assert_not_called()
        self.assertIn("eligible=2 skipped=3 requests=0", text)
        self.assertEqual(before, self.db.read_bytes())

    def test_expired_malformed_and_foreign_credentials(self):
        for token in ("eyJ0.eyJleHAiOjF9.x", "Bearer " + self.key, "bad\r\ntoken", "null", "eyJt.x.x"):
            self.assertEqual(C.session_token(token), "")
        for extra in ({"domain": "other.test"}, {"expires": 1}, {"expires": 0}, {"path": "/account"}):
            cookies = [dict(name="x", value=self.cookie, **extra)]
            self.assertNotIn("Cookie", C.headers_for({"cookies": cookies}, "a.test"))

    def test_stop_after_new_api_public_endpoint(self):
        row = C.accounts(self.db, None, {"b.test"})[0]
        for code, body, state in [(401, "", "auth_expired"), (403, "captcha", "challenge_stop"),
                                  (302, "captcha", "redirect_stop"), (429, "", "forbidden")]:
            get = Mock(return_value=(code, body))
            self.assertEqual(C.collect(row, request=get)["session_state"], state)
            get.assert_called_once()
            self.assertEqual(get.call_args.args[1], {"Accept": "application/json"})

    def test_inventory_projection_and_secret_block(self):
        dest = self.root / "inventory.json"
        self.cli(S, "--export-sanitized-inventory", dest)
        text = dest.read_text(encoding="utf-8")
        self.no_secrets(text)
        data = json.loads(text)
        self.assertEqual(data["count"], 5)
        a, b = data["stations"][:2]
        self.assertEqual(set(a), {"domain", "system_type", "status", "has_api_key", "has_access_token",
                                  "has_session_cookies", "models_count", "groups_count", "updated_at"})
        self.assertTrue(a["has_api_key"] and a["has_access_token"] and not a["has_session_cookies"])
        self.assertTrue(b["has_session_cookies"] and not b["has_access_token"])
        con = sqlite3.connect(self.db)
        con.execute("UPDATE stations SET system_type=?", (self.key,))
        con.commit()
        con.close()
        unsafe = self.root / "unsafe.json"
        self.cli(S, "--export-sanitized-inventory", unsafe, "--valid-hosts-only", fail=True)
        self.assertFalse(unsafe.exists())
        for key in ("access_token", "accessToken", "password", "apiKey", "authorization", "cookies_json"):
            with self.assertRaises(ValueError):
                C.checked_json({key: "short"})
        with self.assertRaises(ValueError):
            C.checked_json({"name": "tiny"}, ["tiny"])

    def test_invalid_domain_rejects_default_and_counts_scoped_exclusion(self):
        con = sqlite3.connect(self.db)
        con.execute("UPDATE stations SET domain=? WHERE domain='a.test'", (self.email,))
        con.commit()
        con.close()
        dest = self.root / "inventory.json"
        self.cli(S, "--export-sanitized-inventory", dest, fail=True)
        self.assertFalse(dest.exists())
        report = self.cli(S, "--export-sanitized-inventory", dest, "--valid-hosts-only")
        self.assertIn("inventory=4 invalid_hosts=1", report)
        self.no_secrets(dest.read_text(encoding="utf-8"))

    def test_dry_run_and_strict_origin(self):
        dest = self.root / "bundle.json"
        self.cli(S, "--export-vault-bundle", dest, "--dry-run", fail=True)
        out = self.cli(S, "--export-vault-bundle", dest, "--dry-run", "--valid-hosts-only")
        self.assertIn("unsafe_bindings=1 parts=1 accounts=3", out)
        self.assertFalse(dest.exists())
        self.cli(S, "--export-vault-bundle", dest, "--password-stdin", "--targets", "a.test", fail=True)
        self.assertFalse(dest.exists())

    def test_migration_contract_and_chunk_limits(self):
        S.check_schema()
        bad = self.root / "invalid.sql"
        bad.write_text("CREATE TABLE user_accounts(id INTEGER);")
        with self.assertRaises(ValueError):
            S.check_schema(bad)
        sizes = [n for _, n in S.plaintext_parts([{}] * 501)]
        self.assertEqual(sizes, [500, 1])
        if _HAS_CRYPTOGRAPHY:
            bundle = S.encrypted_bundle([{"note": "中" * 70000}] * 2, self.password)
            self.assertEqual(len(bundle["parts"]), 2)
            self.assertEqual(len({p["vaultIv"] for p in bundle["parts"]}), 2)
            self.assertTrue(all(len(p["vaultCipher"]) <= 480000 for p in bundle["parts"]))
        with self.assertRaises(ValueError):
            list(S.plaintext_parts([{"note": "x" * 360000}]))

    @unittest.skipUnless(_HAS_CRYPTOGRAPHY, "AES-GCM vault encryption requires optional cryptography package")
    @unittest.skipUnless(_node_supports_strip_types(), "Web Crypto interoperability requires Node with --experimental-strip-types")
    def test_web_helper_decrypts_cli_output_and_rejects_tamper(self):
        dest = self.root / "bundle.json"
        pw = "中文-" + uuid4().hex
        self.cli(S, "--export-vault-bundle", dest, "--password-stdin", "--targets", "a.test,b.test",
                 stdin=pw + "\n")
        text = dest.read_text(encoding="utf-8")
        self.no_secrets(text)
        self.assertNotIn(pw, text)
        bundle = json.loads(text)
        self.assertEqual(bundle["parts"][0]["siteCount"], 2)
        script = """
        import {deriveVaultKey,decryptVaultJson} from './v2/apps/web/src/lib/vaultCrypto.ts';
        import {readFileSync} from 'node:fs';
        const {pw,bundle,key,email,password}=JSON.parse(readFileSync(0,'utf8'));
        const k=await deriveVaultKey(pw,bundle.vaultSalt);
        const {vaultCipher:c,vaultIv:i}=bundle.parts[0];
        const data=await decryptVaultJson(k,c,i);
        const a=data.entries[0];
        if(data.v!==2 || data.entries.length!==2 || a.apiKey!==key || a.accountEmail!==email ||
           a.accountSecret!==password || 'cookies_json' in a || 'access_token' in a) process.exit(1);
        try {await decryptVaultJson(k,(c[0]==='A'?'B':'A')+c.slice(1),i);process.exit(2)} catch {}
        """
        payload = dict(pw=pw, bundle=bundle, key=self.key, email=self.email, password=self.password)
        run = subprocess.run(["node", "--experimental-strip-types", "--input-type=module", "-e", script],
                             cwd=C.ROOT, input=json.dumps(payload).encode(), capture_output=True, timeout=15)
        self.assertEqual(run.returncode, 0)

    def test_merge_offline_shards_and_cli(self):
        public = self.root / "postlogin-l1.json"
        shards = self.root / "shards"
        old = C.l1_snapshot({"concurrency": 1})
        public.write_text(C.checked_json({"stations": {"a.test": old, "b.test": old}}), encoding="utf8")
        self.cli(S, "--l1-source", public, "--shard-dir", shards)
        before = {p.name: p.read_bytes() for p in shards.glob("*.json")}
        self.assertEqual(set(before), {f"{i:02x}.json" for i in range(64)})
        with patch.object(C, "collect", return_value={"domain": "a.test", "concurrency": 3, "balance": 1}):
            self.cli(C, "--targets", "a.test,d.test", "--merge-existing", "--l1-out", public,
                     "--shard-dir", shards, "--out", self.root / "private.json")
        key = f"{int(hashlib.md5(b'a.test').hexdigest()[:2],16)%64:02x}.json"
        self.assertEqual([p.name for p in shards.glob("*.json") if before[p.name] != p.read_bytes()], [key])
        data = json.loads(public.read_bytes())["stations"]
        self.assertEqual(data["b.test"], old)
        self.assertEqual(data["a.test"]["concurrency"], 3)
        self.assertNotIn("balance", data["a.test"])
        index = json.loads(public.with_suffix(".index.json").read_bytes())
        self.assertEqual(sum(index["shards"].values()), 2)
        retry = C.l1_files({"a.test": {"session_state": "auth_expired"}}, public, shards, True)
        self.assertEqual(json.loads(retry[public])["stations"], data)
        self.assertTrue(all(not C.SECRET_RE.search(s) for s in retry.values()))
        public.unlink()
        with self.assertRaises(ValueError):
            C.l1_files({}, public, shards, True)


if __name__ == "__main__":
    unittest.main()
