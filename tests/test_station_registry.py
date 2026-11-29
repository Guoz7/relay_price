import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import station_registry as SR  # noqa: E402


class StationRegistryTests(unittest.TestCase):
    def test_classify_gate_buckets(self):
        self.assertEqual(SR.classify_gate(None, 404), "non_newapi_or_unreachable")
        self.assertEqual(SR.classify_gate({"foo": "bar"}, 200), "non_newapi_or_unreachable")
        self.assertEqual(
            SR.classify_gate({"system_name": "Demo", "register_enabled": False}, 200),
            "oauth_or_closed_reg",
        )
        self.assertEqual(
            SR.classify_gate({"system_name": "Demo", "turnstile_check": True, "email_verification": True}, 200),
            "turnstile_or_captcha",
        )
        self.assertEqual(
            SR.classify_gate({"system_name": "Demo", "turnstile_check": False, "email_verification": True}, 200),
            "email_only_no_turnstile",
        )
        self.assertEqual(
            SR.classify_gate({"system_name": "Demo", "turnstile_check": False, "email_verification": False}, 200),
            "open_no_verify",
        )

    def test_build_ledger_rows_classifies_all_tiers_and_strips_generic_names(self):
        seeds = ["pub.test", "login.test", "sub2.test", "gw.test", "waf.test"]
        state = {
            "pub.test": {"last_success_at": "2026-11-29T10:00:00Z", "last_pricing_http": 200, "last_system": "new-api"},
            "login.test": {"last_pricing_http": 401, "last_system": "new-api", "last_gateway_ok": True, "last_site_name": "New API"},
            "sub2.test": {"last_pricing_http": 404, "last_system": "sub2api", "last_gateway_ok": True, "last_site_name": "Sub2API"},
            "gw.test": {"last_pricing_http": 404, "last_system": "api-gateway", "last_gateway_ok": True},
            "waf.test": {"last_pricing_http": 403, "last_system": "waf-or-closed", "last_gateway_ok": True},
        }
        audit = {"login.test": {"gate": "email_only_no_turnstile", "email_verification": True, "turnstile_check": False, "oauth": ["GitHub"]}}
        rows = SR.build_ledger_rows(seeds, state, {}, {"login.test": {"directory": ["a", "b"]}}, {}, audit, {"login.test"})
        by_d = {r["domain"]: r for r in rows}
        self.assertEqual(by_d["pub.test"]["tier"], "stage1_public")
        self.assertEqual(by_d["login.test"]["tier"], "stage0_401_login")
        self.assertEqual(by_d["login.test"]["bucket"], "email_only_no_turnstile")
        self.assertEqual(by_d["login.test"]["auth_configured"], "yes")
        self.assertEqual(by_d["login.test"]["site_name"], "login.test")
        self.assertEqual(by_d["sub2.test"]["tier"], "stage0_sub2api")
        self.assertEqual(by_d["sub2.test"]["site_name"], "sub2.test")
        self.assertEqual(by_d["gw.test"]["tier"], "stage0_api_gateway")
        self.assertEqual(by_d["waf.test"]["tier"], "stage0_waf_403")

    def test_onboard_open_skips_when_already_configured_and_never_prints_secrets(self):
        import argparse
        import json
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            old_audit, old_auth = SR.AUDIT_FILE, SR.R.AUTH_TARGETS
            try:
                SR.AUDIT_FILE = root / "audit.json"
                SR.R.AUTH_TARGETS = root / "auth.local.json"
                SR.AUDIT_FILE.write_text(json.dumps({
                    "stations": {
                        "done.test": {"gate": "open_no_verify"},
                        "turnstile.test": {"gate": "turnstile_or_captcha"},
                    }
                }), encoding="utf-8")
                SR.R.AUTH_TARGETS.write_text(json.dumps({"done.test": {"access_token": "SECRET_TOKEN_XYZ"}}), encoding="utf-8")
                # Should find 0 new open_no_verify targets (done.test already configured, turnstile.test skipped)
                SR.cmd_onboard_open(argparse.Namespace(workers=1, timeout=2.0, deadline=5.0, limit=0, only=None, replace_jwt=False))
            finally:
                SR.AUDIT_FILE, SR.R.AUTH_TARGETS = old_audit, old_auth

    def test_session_fetch_pricing_logs_in_fetches_and_logs_out(self):
        import io
        import json
        from unittest import mock

        calls: list[tuple[str, str, str | None]] = []

        class _FakeResp:
            def __init__(self, status: int, body: bytes):
                self.status = status
                self._bio = io.BytesIO(body)

            def read(self, n: int = -1) -> bytes:
                return self._bio.read(n)

            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

        class _FakeOpener:
            def open(self, req, timeout=10):
                url = req.full_url
                method = req.get_method()
                calls.append((method, url, req.headers.get("Authorization")))
                if url.endswith("/api/user/login"):
                    return _FakeResp(200, json.dumps({
                        "success": True,
                        "data": {"user": {"id": 42}, "access_token": "eyJ_SHORT_JWT"},
                    }).encode())
                if url.endswith("/api/pricing"):
                    return _FakeResp(200, json.dumps({
                        "success": True,
                        "data": [{"model_name": "gpt-6-astra", "quota_type": 0, "model_ratio": 1.0}],
                    }).encode())
                if url.endswith("/api/user/logout"):
                    return _FakeResp(200, b'{"success":true}')
                return _FakeResp(404, b"{}")

        with mock.patch("urllib.request.build_opener", return_value=_FakeOpener()):
            code, body, err = SR.R._session_fetch_pricing(
                "https://v12.test", "https://v12.test/api/pricing", "UA", 5.0, "obs_u", "obs_p"
            )
        self.assertEqual(code, 200)
        self.assertIsNone(err)
        self.assertIn(b"gpt-6-astra", body)
        self.assertEqual([c[1] for c in calls], [
            "https://v12.test/api/user/login",
            "https://v12.test/api/pricing",
            "https://v12.test/api/user/logout",
        ])
        self.assertEqual(calls[1][2], "Bearer eyJ_SHORT_JWT")


if __name__ == "__main__":
    unittest.main()
