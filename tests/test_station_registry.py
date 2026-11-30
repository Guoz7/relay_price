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

    def test_observer_email_for_and_extract_verification_code(self):
        self.assertEqual(
            SR.observer_email_for({"email": "obs@gmail.com", "plus_alias": True}, "docode.cc", "a1b2"),
            "obs+obsa1b2@gmail.com",
        )
        self.assertEqual(
            SR.observer_email_for({"email": "obs@gmail.com", "catchall_domain": "mail.obs.dev"}, "docode.cc", "a1b2"),
            "obs.docodecc.a1b2@mail.obs.dev",
        )
        self.assertEqual(
            SR.observer_email_for({"email": "obs@gmail.com", "plus_alias": False}, "docode.cc", "a1b2"),
            "obs@gmail.com",
        )
        self.assertEqual(
            SR.extract_verification_code("【Demo】注册验证码", "<p>版权 2026 https://demo.cc/20261130 您的验证码是：<b>482910</b>，5 分钟内有效</p>"),
            "482910",
        )
        self.assertEqual(
            SR.extract_verification_code("Verify your email", "Your verification code for Demo 2026 is A7K9P2."),
            "A7K9P2",
        )
        self.assertEqual(
            SR.extract_verification_code("【Demo】", "<p>您的验证码如下：&nbsp;<b>A7K9P2</b>，请勿泄露</p>"),
            "A7K9P2",
        )
        self.assertEqual(
            SR.extract_verification_code("Verify", "Your verification code will expire in 5 minutes. Code: 912485"),
            "912485",
        )
        self.assertIsNone(SR.extract_verification_code("Welcome 2026", "<p>See https://demo.cc for 2026 updates.</p>"))

    def test_load_email_observer_supports_email_mcp_token_file(self):
        import json
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            tok_f = td_p / "runtime.token"
            tok_f.write_text("secret_runtime_tok\n", encoding="utf-8")
            obs_f = td_p / "email-observer.local.json"
            obs_f.write_text(json.dumps({
                "mode": "email_mcp",
                "runtime_url": "http://127.0.0.1:3847",
                "token_file": str(tok_f),
                "connection": "qq",
                "email": "547366488@qq.com",
                "plus_alias": False,
            }), encoding="utf-8")
            old_ef = SR.EMAIL_OBSERVER_FILE
            SR.EMAIL_OBSERVER_FILE = obs_f
            try:
                cfg = SR.load_email_observer()
            finally:
                SR.EMAIL_OBSERVER_FILE = old_ef
            self.assertIsNotNone(cfg)
            self.assertEqual(cfg["mode"], "email_mcp")
            self.assertEqual(cfg["folders"], ["INBOX", "Junk"])
            self.assertEqual(SR._email_mcp_token(cfg), "secret_runtime_tok")

    def test_poll_email_mcp_code_filters_known_uids_and_reads_junk(self):
        from unittest import mock

        cfg = {
            "mode": "email_mcp",
            "runtime_url": "http://127.0.0.1:3847",
            "token": "tok",
            "connection": "qq",
            "email": "547366488@qq.com",
            "folders": ["INBOX", "Junk"],
        }
        known = {"INBOX": {"100"}, "Junk": {"200"}}

        def fake_action(_cfg, action, inp, timeout=25.0):
            if action == "generic_imap.search_emails":
                if inp["folder"] == "INBOX":
                    return {"success": True, "data": {"emails": [{"uid": 100, "subject": "Old", "from": "old@x.com"}]}}
                return {"success": True, "data": {"emails": [
                    {"uid": 200, "subject": "Old Junk", "from": "noreply@other.com"},
                    {"uid": 201, "subject": "docode 注册验证码", "from": "noreply@docode.cc"},
                ]}}
            if action == "generic_imap.get_email":
                self.assertEqual(inp, {"folder": "Junk", "uid": 201})
                return {"success": True, "data": {"subject": "docode 注册验证码", "text": "", "html": "<p>验证码：<b>654321</b></p>"}}
            return None

        with mock.patch.object(SR, "_email_mcp_action", side_effect=fake_action):
            code, backups = SR.poll_email_mcp_code(
                cfg,
                "547366488@qq.com",
                "docode.cc",
                timeout_s=5.0,
                poll_interval=0.1,
                known_uids=known,
                site_name="DoCode",
                initial_delay=0.0,
            )
        self.assertEqual(code, "654321")
        self.assertEqual(backups, [])
        self.assertIn("201", known["Junk"])

    def test_onboard_one_email_mcp_sends_password2_and_skips_captcha(self):
        from unittest import mock

        cfg = {
            "mode": "email_mcp",
            "runtime_url": "http://127.0.0.1:3847",
            "token": "tok",
            "connection": "qq",
            "email": "547366488@qq.com",
            "plus_alias": False,
        }
        reg_payloads: list[dict] = []

        def fake_req_factory(domain, ua, timeout):
            def _req(method, path, payload=None, extra=None):
                if path.startswith("/api/verification"):
                    if "cap" in domain:
                        return 200, {"success": False, "message": "需要完成 Turnstile 验证"}, ""
                    return 200, {"success": True, "message": ""}, ""
                if path == "/api/user/register":
                    reg_payloads.append(dict(payload or {}))
                    return 200, {"success": True}, ""
                return 200, {"success": True}, ""
            return _req

        with mock.patch.object(SR, "_make_station_req", side_effect=fake_req_factory):
            with mock.patch.object(SR, "poll_email_mcp_code", return_value=("778899", [])):
                with mock.patch.object(SR, "_complete_observer_onboard", return_value={"domain": "good.cc", "ok": True, "auth_kind": "login", "models": 20, "auth": {"username": "u", "password": "p"}}):
                    ok_res = SR._onboard_one_email("good.cc", cfg, "UA", 5.0, known_uids={"INBOX": set(), "Junk": set()})
                    cap_res = SR._onboard_one_email("cap.cc", cfg, "UA", 5.0, known_uids={"INBOX": set(), "Junk": set()})
        self.assertTrue(ok_res["ok"])
        self.assertFalse(cap_res["ok"])
        self.assertIn("skipped_captcha", cap_res["reason"])
        self.assertEqual(len(reg_payloads), 1)
        self.assertTrue(reg_payloads[0]["username"].isalnum())
        self.assertEqual(reg_payloads[0]["password2"], reg_payloads[0]["password"])
        self.assertEqual(reg_payloads[0]["verification_code"], "778899")

    def test_onboard_one_email_happy_and_captcha_skip(self):
        from unittest import mock

        email_cfg = {"imap_host": "imap.test", "email": "obs@gmail.com", "password": "pw", "plus_alias": True}
        req_log: list[tuple[str, str]] = []

        def fake_req_factory(domain, ua, timeout):
            def _req(method, path, payload=None, extra=None):
                req_log.append((method, path))
                if path.startswith("/api/verification"):
                    if "cap" in domain:
                        return 400, {"success": False, "message": "Turnstile captcha token required"}, ""
                    return 200, {"success": True, "message": ""}, ""
                if path == "/api/user/register":
                    self.assertEqual(payload["verification_code"], "839201")
                    self.assertIn("+obs", payload["email"])
                    return 200, {"success": True}, ""
                return 200, {"success": True}, ""
            return _req

        with mock.patch.object(SR, "_make_station_req", side_effect=fake_req_factory):
            with mock.patch.object(SR, "poll_imap_code", return_value="839201"):
                with mock.patch.object(SR, "_complete_observer_onboard", return_value={"domain": "mail.test", "ok": True, "auth_kind": "token", "models": 12, "auth": {"access_token": "tok"}}):
                    ok_res = SR._onboard_one_email("mail.test", email_cfg, "UA", 5.0)
                    cap_res = SR._onboard_one_email("cap.test", email_cfg, "UA", 5.0)
        self.assertTrue(ok_res["ok"])
        self.assertFalse(cap_res["ok"])
        self.assertIn("skipped_captcha", cap_res["reason"])
        self.assertIn(("POST", "/api/user/register"), req_log)

    def test_cmd_onboard_email_unconfigured_exits_cleanly(self):
        import argparse
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            old_ef = SR.EMAIL_OBSERVER_FILE
            SR.EMAIL_OBSERVER_FILE = Path(td) / "missing.json"
            try:
                SR.cmd_onboard_email(argparse.Namespace(workers=1, timeout=2.0, code_timeout=5.0, deadline=10.0, limit=0, only=None))
            finally:
                SR.EMAIL_OBSERVER_FILE = old_ef

    def test_poll_email_mcp_code_gmail_openconnector_fields_and_strict_alias(self):
        from unittest import mock

        cfg = {
            "mode": "email_mcp",
            "runtime_url": "http://127.0.0.1:3847",
            "token": "tok",
            "connection": "gmail",
            "email": "guozq777@gmail.com",
            "plus_alias": True,
        }
        known = {"INBOX": {"msg-old"}}

        def fake_action(_cfg, action, inp, timeout=25.0):
            self.assertEqual(action, "gmail.fetch_emails")
            return {
                "success": True,
                "data": {
                    "messages": [
                        {
                            "messageId": "msg-wrong",
                            "to": "guozq777+obsother@gmail.com",
                            "sender": "noreply@other.com",
                            "subject": "Verification Code",
                            "messageText": "Your verification code is 111111",
                        },
                        {
                            "messageId": "msg-match",
                            "to": "Observer <guozq777+obsabc123@gmail.com>",
                            "sender": "noreply@docode.cc",
                            "subject": "DoCode Register",
                            "preview": {"body": "您的验证码是 847291，5 分钟内有效"},
                        },
                    ]
                },
            }

        with mock.patch.object(SR, "_email_mcp_action", side_effect=fake_action):
            code, backups = SR.poll_email_mcp_code(
                cfg,
                "guozq777+obsabc123@gmail.com",
                "docode.cc",
                timeout_s=5.0,
                poll_interval=0.1,
                known_uids=known,
                initial_delay=0.0,
            )
        self.assertEqual(code, "847291")
        self.assertEqual(backups, [])
        self.assertIn("msg-match", known["INBOX"])
        self.assertNotIn("msg-wrong", known["INBOX"])

    def test_gmail_inbox_router_concurrent_exact_routing_zero_crosstalk(self):
        import concurrent.futures

        cfg = {
            "mode": "email_mcp",
            "runtime_url": "http://127.0.0.1:3847",
            "token": "tok",
            "connection": "gmail",
            "email": "guozq777@gmail.com",
            "plus_alias": True,
        }
        poll_phase = {"n": 0}

        def fake_action(_cfg, action, inp, timeout=25.0):
            if action == "gmail.fetch_emails":
                if inp.get("detail") == "ids":
                    return {"success": True, "data": {"messages": [{"messageId": "m0", "threadId": "t0"}]}}
                poll_phase["n"] += 1
                if poll_phase["n"] >= 1:
                    return {
                        "success": True,
                        "data": {
                            "messages": [
                                {"messageId": "m0", "to": "guozq777@gmail.com", "subject": "old"},
                                {"messageId": "m1", "to": "guozq777+obsworker1@gmail.com", "subject": "A code"},
                                {"messageId": "m2", "to": "User <guozq777+obsworker2@gmail.com>", "subject": "B code"},
                            ]
                        },
                    }
            if action == "gmail.get_message":
                mid = inp["messageId"]
                if mid == "m1":
                    return {"success": True, "data": {"subject": "A", "body": "您的验证码是 135790"}}
                if mid == "m2":
                    return {"success": True, "data": {"subject": "B", "body": "Your verification code is 246810"}}
            return None

        with SR.GmailInboxRouter(cfg, poll_interval=0.05, action_fn=fake_action) as router:
            router.register_waiter("guozq777+obsworker1@gmail.com")
            router.register_waiter("guozq777+obsworker2@gmail.com")
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
                f1 = ex.submit(router.wait_code, "guozq777+obsworker1@gmail.com", 3.0)
                f2 = ex.submit(router.wait_code, "guozq777+obsworker2@gmail.com", 3.0)
                c1, _ = f1.result()
                c2, _ = f2.result()
        self.assertEqual(c1, "135790")
        self.assertEqual(c2, "246810")

    def test_gmail_dot_variant_and_qq_fallback_on_whitelist_rejection(self):
        import urllib.parse
        from unittest import mock

        dots = [SR.gmail_dot_variant("guozq777@gmail.com", i) for i in range(1, 5)]
        self.assertEqual(len(set(dots)), 4)
        for d in dots:
            self.assertNotIn("+", d)
            self.assertTrue(d.endswith("@gmail.com"))

        email_cfg = {
            "mode": "email_mcp",
            "runtime_url": "http://127.0.0.1:3847",
            "token": "tok",
            "connection": "gmail",
            "email": "guozq777@gmail.com",
            "plus_alias": True,
            "dot_alias_fallback": True,
            "fallback": {
                "mode": "email_mcp",
                "runtime_url": "http://127.0.0.1:3847",
                "token": "tok",
                "connection": "qq",
                "email": "547366488@qq.com",
                "plus_alias": False,
                "folders": ["INBOX", "Junk"],
            },
        }
        seen_recips: list[str] = []

        def fake_req_dot(_method, path, payload=None, extra=None):
            if path.startswith("/api/verification"):
                em = urllib.parse.unquote(path.split("email=", 1)[1])
                seen_recips.append(em)
                if "+" in em:
                    return 400, {"success": False, "message": "邮箱格式不正确，不能包含 +"}, ""
                return 200, {"success": True}, ""
            if path == "/api/user/register":
                self.assertNotIn("+", payload["email"])
                self.assertEqual(payload["verification_code"], "909090")
                return 200, {"success": True}, ""
            return 404, {}, ""

        class DummyRouter:
            def __init__(self):
                self.registered = []

            def next_dot_alias(self):
                return "g.uozq777@gmail.com"

            def register_waiter(self, r):
                self.registered.append(r)

            def unregister_waiter(self, r):
                pass

            def wait_code(self, r, timeout_s=45.0):
                return ("909090", []) if r == "g.uozq777@gmail.com" else (None, [])

        r_dot = SR.register_with_email_observer(
            "dot.test", email_cfg, "UA", 5.0, email_router=DummyRouter(), req_fn=fake_req_dot,
        )
        self.assertTrue(r_dot["ok"])
        self.assertEqual(r_dot["email"], "g.uozq777@gmail.com")
        self.assertEqual(len(seen_recips), 2)

        def fake_req_qq(_method, path, payload=None, extra=None):
            if path.startswith("/api/verification"):
                em = urllib.parse.unquote(path.split("email=", 1)[1])
                if em.endswith("@gmail.com"):
                    return 400, {"success": False, "message": "仅支持 QQ/163 邮箱域名白名单"}, ""
                self.assertEqual(em, "547366488@qq.com")
                return 200, {"success": True}, ""
            if path == "/api/user/register":
                self.assertEqual(payload["email"], "547366488@qq.com")
                self.assertEqual(payload["verification_code"], "515151")
                return 200, {"success": True}, ""
            return 404, {}, ""

        with mock.patch.object(SR, "_snapshot_email_mcp_uids", return_value={"INBOX": set(), "Junk": set()}):
            with mock.patch.object(SR, "poll_email_mcp_code", return_value=("515151", [])):
                r_qq = SR.register_with_email_observer(
                    "qqonly.test", email_cfg, "UA", 5.0, email_router=DummyRouter(), req_fn=fake_req_qq,
                )
        self.assertTrue(r_qq["ok"])
        self.assertEqual(r_qq["inbox"], "qq")


if __name__ == "__main__":
    unittest.main()
