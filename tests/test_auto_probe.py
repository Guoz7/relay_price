import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import auto_probe as AP  # noqa: E402


class AutoProbeTests(unittest.TestCase):
    def test_gate_skip_aborts_immediately_without_register(self):
        calls: list[tuple[str, str]] = []

        def fake_req_factory(domain, ua, timeout):
            def _req(method, path, payload=None, extra=None):
                calls.append((method, path))
                if path == "/api/status":
                    return 200, {"success": True, "data": {"system_name": "Demo", "turnstile_check": True, "email_verification": False}}, ""
                raise AssertionError(f"unexpected call after gate abort: {method} {path}")
            return _req

        res = AP.probe_one_station("gated.test", ua="UA", req_factory=fake_req_factory)
        self.assertEqual(res["status"], "skip_gate")
        self.assertIn("turnstile_or_captcha", res["reason"])
        self.assertIsNone(res.get("verif_event"))
        self.assertEqual(calls, [("GET", "/api/status")])

        # Also check email_verification gate
        def fake_email_factory(domain, ua, timeout):
            def _req(method, path, payload=None, extra=None):
                if path == "/api/status":
                    return 200, {"success": True, "data": {"system_name": "Demo", "turnstile_check": False, "email_verification": True}}, ""
                raise AssertionError("should not register on email_verification=True")
            return _req

        res2 = AP.probe_one_station("mail.test", ua="UA", req_factory=fake_email_factory)
        self.assertEqual(res2["status"], "skip_gate")
        self.assertIn("email_only_no_turnstile", res2["reason"])

    def test_full_open_flow_register_checkin_mint_probe_and_logout(self):
        calls: list[tuple[str, str]] = []
        created = {"done": False}
        checked_in = {"done": False}

        def fake_req_factory(domain, ua, timeout):
            def _req(method, path, payload=None, extra=None):
                calls.append((method, path))
                if path == "/api/status":
                    return 200, {"success": True, "data": {"system_name": "OpenRelay", "turnstile_check": False, "email_verification": False, "checkin_enabled": True}}, ""
                if path == "/api/user/register":
                    return 200, {"success": True, "message": "ok"}, ""
                if path == "/api/user/login":
                    return 200, {"success": True, "data": {"user": {"id": 9}, "access_token": "eyJ_JWT_LOGIN"}}, ""
                if path == "/api/user/self":
                    q = 100000 if checked_in["done"] else 0
                    return 200, {"success": True, "data": {"id": 9, "quota": q, "group": "default"}}, ""
                if path == "/api/user/checkin":
                    checked_in["done"] = True
                    return 200, {"success": True, "data": {"quota_awarded": 100000}}, ""
                if path.startswith("/api/token/") and method == "GET":
                    if not created["done"]:
                        return 200, {"success": True, "data": {"items": []}}, ""
                    # Paginated items shape with MASKED key preview (requires POST /api/token/{id}/key)
                    return 200, {"success": True, "data": {"items": [{"id": 77, "name": "radar-probe", "status": 1, "key": "sk-SEC***999"}]}}, ""
                if path == "/api/token/77/key" and method == "POST":
                    return 200, {"success": True, "data": {"key": "SECRET_KEY_BODY_999_UNMASKED_RAW_TOKEN"}}, ""
                if path == "/api/token/" and method == "POST":
                    created["done"] = True
                    return 200, {"success": True, "message": ""}, ""
                if path == "/api/user/logout":
                    return 200, {"success": True}, ""
                return 404, {}, "HTTP 404"
            return _req

        def fake_models(base_url, api_key, ua, timeout):
            self.assertEqual(api_key, "sk-SECRET_KEY_BODY_999_UNMASKED_RAW_TOKEN")
            return 200, ["gpt-4o-mini", "deepseek-v4.1-flash"], ""

        def fake_suite(base_url, api_key, model, protocol="auto", checks=None, **kw):
            self.assertEqual(model, "deepseek-v4.1-flash")
            if checks == ["fingerprint"]:
                return {
                    "upstream_calls": 1,
                    "results": [{"id": "fingerprint", "status": "pass", "ms": 320, "telemetry": {"ttfb_ms": 180}, "evidence": {"http_status": 200, "echo_ok": True, "math_ok": True, "returned_model": "deepseek-v4.1-flash"}}],
                }
            if checks == ["tool"]:
                return {
                    "upstream_calls": 1,
                    "results": [{"id": "tool", "status": "pass", "ms": 290, "evidence": {}}],
                }
            raise AssertionError(f"unexpected checks: {checks}")

        res = AP.probe_one_station(
            "open.test",
            ua="UA",
            req_factory=fake_req_factory,
            models_fetcher=fake_models,
            suite_runner=fake_suite,
        )
        self.assertEqual(res["verdict"], "authentic")
        self.assertEqual(res["status"], "authentic")
        self.assertEqual(res["verif_event"]["source_type"], "self_probe")
        self.assertEqual(res["verif_event"]["source_name"], "agentied")
        self.assertEqual(res["probe_rec"]["mode"], "auth")
        self.assertTrue(res["probe_rec"]["auth_pass"])
        # Mandatory logout in finally
        self.assertEqual(calls[-1], ("POST", "/api/user/logout"))
        # Zero secrets in public outputs
        serialized = json.dumps({"ev": res["verif_event"], "pr": res["probe_rec"], "reason": res["reason"]}, ensure_ascii=False)
        self.assertNotIn("SECRET_KEY_BODY_999", serialized)
        self.assertNotIn(res["account"]["password"], serialized)

    def test_verdict_classification_tamper_cross_family_and_errors(self):
        # 1. Tamper accepted -> fake
        def fake_req_list(domain, ua, timeout):
            def _req(method, path, payload=None, extra=None):
                if path == "/api/user/login":
                    return 200, {"success": True, "data": {"id": 1}}, ""
                if path == "/api/user/self":
                    return 200, {"success": True, "data": {"id": 1, "quota": 500000, "group": "default"}}, ""
                if path.startswith("/api/token/") and method == "GET":
                    # List shape with existing long unmasked sk- key
                    return 200, {"success": True, "data": [{"id": 5, "name": "radar-probe", "status": 1, "key": "sk-EXISTING_KEY_0123456789ABCDEF"}]}, ""
                if path == "/api/user/logout":
                    return 200, {"success": True}, ""
                return 404, {}, ""
            return _req

        def suite_tamper(base_url, api_key, model, protocol="auto", checks=None, **kw):
            if checks == ["fingerprint"]:
                return {"upstream_calls": 1, "results": [{"id": "fingerprint", "status": "pass", "ms": 200, "telemetry": {}, "evidence": {"http_status": 200, "math_ok": True, "returned_model": model}}]}
            if checks == ["tool"]:
                return {"upstream_calls": 1, "results": [{"id": "tool", "status": "pass", "ms": 200, "evidence": {}}]}
            if checks == ["thinking"]:
                return {"upstream_calls": 3, "tamper_accepted": True, "results": [{"id": "thinking", "status": "fail", "ms": 400, "evidence": {"tamper_result": "accepted"}}]}
            raise AssertionError(checks)

        r_fake = AP.probe_one_station(
            "tamper.test",
            ua="UA",
            auth_entry={"username": "u", "password": "p"},
            req_factory=fake_req_list,
            models_fetcher=lambda *a: (200, ["claude-sonnet-5-5"], ""),
            suite_runner=suite_tamper,
        )
        self.assertEqual(r_fake["verdict"], "fake")
        self.assertTrue(r_fake["probe_rec"]["tamper_accepted"])

        # 2. Cross-family HTTP 200 -> suspect
        def suite_spoof(base_url, api_key, model, protocol="auto", checks=None, **kw):
            if checks == ["fingerprint"]:
                return {"upstream_calls": 1, "results": [{"id": "fingerprint", "status": "fail", "ms": 210, "telemetry": {}, "evidence": {"http_status": 200, "math_ok": True, "returned_model": "deepseek-chat"}}]}
            raise AssertionError(checks)

        r_susp = AP.probe_one_station(
            "spoof.test",
            ua="UA",
            auth_entry={"username": "u", "password": "p"},
            req_factory=fake_req_list,
            models_fetcher=lambda *a: (200, ["claude-sonnet-5-5"], ""),
            suite_runner=suite_spoof,
        )
        self.assertEqual(r_susp["verdict"], "suspect")
        self.assertIsNotNone(r_susp["verif_event"])

        # 3. 402 / 429 / 503 must NOT emit verification event
        for code in (402, 429, 503):
            def suite_err(base_url, api_key, model, protocol="auto", checks=None, _c=code, **kw):
                return {"upstream_calls": 1, "results": [{"id": "fingerprint", "status": "fail", "ms": 150, "telemetry": {}, "evidence": {"http_status": _c, "error": f"HTTP {_c}"}}]}

            r_err = AP.probe_one_station(
                f"err{code}.test",
                ua="UA",
                auth_entry={"username": "u", "password": "p"},
                req_factory=fake_req_list,
                models_fetcher=lambda *a: (200, ["deepseek-v4.1-flash"], ""),
                suite_runner=suite_err,
            )
            self.assertIsNone(r_err["verdict"])
            self.assertIsNone(r_err["verif_event"])
            self.assertIsNone(r_err["probe_rec"])

    def test_shard_partitioning_is_disjoint_and_exhaustive(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            raw = root / "raw"
            raw.mkdir()
            for i in range(10):
                import gzip
                with gzip.open(raw / f"s{i:02d}.test.json.gz", "wt", encoding="utf-8") as fh:
                    json.dump({"system": "new-api", "status": {"turnstile_check": False, "email_verification": False}, "pricing": {"data": [{"model_name": "m1"}]}}, fh)
            old_raw, old_data, old_at = AP.R.RAW, AP.DATA, AP.R.AUTH_TARGETS
            try:
                AP.R.RAW = raw
                AP.DATA = root
                AP.R.AUTH_TARGETS = root / "missing.json"
                all_t = [t["domain"] for t in AP.collect_targets("stage1-open", include_done=True)]
                self.assertEqual(len(all_t), 10)
                shards = [
                    [t["domain"] for t in AP.collect_targets("stage1-open", include_done=True, shard=(k, 4))]
                    for k in range(4)
                ]
                merged = [d for s in shards for d in s]
                self.assertEqual(len(merged), 10)
                self.assertEqual(set(merged), set(all_t))
                for i in range(4):
                    for j in range(i + 1, 4):
                        self.assertFalse(set(shards[i]) & set(shards[j]))
            finally:
                AP.R.RAW, AP.DATA, AP.R.AUTH_TARGETS = old_raw, old_data, old_at

    def test_unlimited_token_upgrade_and_pricing_group_and_multimodel_fallback(self):
        put_calls = []
        mint_groups = []
        tried_models = []

        def fake_req_factory(domain, ua, timeout):
            def _req(method, path, payload=None, extra=None):
                if path == "/api/user/login":
                    return 200, {"success": True, "data": {"id": 1}}, ""
                if path == "/api/user/self":
                    return 200, {"success": True, "data": {"id": 1, "quota": 25000000, "group": "default"}}, ""
                if path.startswith("/api/token/") and method == "GET":
                    # Existing capped token (500000 < 25M) in deprecated default group
                    return 200, {"success": True, "data": [{"id": 9, "name": "radar-probe", "status": 1, "unlimited_quota": False, "remain_quota": 500000, "group": "default", "key": "sk-CAP***999"}]}, ""
                if path == "/api/token/9/key":
                    return 200, {"success": True, "data": {"key": "sk-EXISTING_UNMASKED_KEY_0123456789ABCD"}}, ""
                if path == "/api/token/" and method == "PUT":
                    put_calls.append(payload)
                    return 200, {"success": True}, ""
                if path == "/api/token/" and method == "POST":
                    mint_groups.append(payload.get("group"))
                    if payload.get("unlimited_quota"):
                        return 200, {"success": True, "data": {"key": "sk-MINTED_UNLIMITED_KEY_0123456789ABCD", "id": 10}}, ""
                    return 400, {"success": False, "message": "err"}, "HTTP 400"
                if path == "/api/pricing":
                    return 200, {
                        "success": True,
                        "group_ratio": {"default": 1.0, "vip": 0.5},
                        "usable_group": {"default": "d", "vip": "v"},
                        "data": [
                            {"model_name": "deepseek-v4.1-flash", "quota_type": 0, "model_ratio": 0.5},
                            {"model_name": "gpt-4o-mini", "quota_type": 0, "model_ratio": 0.2},
                        ],
                    }, ""
                if path == "/api/user/self/groups":
                    return 200, {"success": True, "data": {"vip": {"ratio": 0.5}}}, ""
                if path == "/api/user/logout":
                    return 200, {"success": True}, ""
                return 404, {}, ""
            return _req

        def fake_suite(base_url, api_key, model, protocol="auto", checks=None, **kw):
            if checks == ["fingerprint"]:
                tried_models.append((api_key[-4:], model))
                if api_key.startswith("sk-EXISTING"):
                    return {"upstream_calls": 1, "results": [{"id": "fingerprint", "status": "fail", "ms": 100, "telemetry": {}, "evidence": {"http_status": 403, "error": "Group default has been deprecated"}}]}
                if model == "deepseek-v4.1-flash":
                    return {"upstream_calls": 1, "results": [{"id": "fingerprint", "status": "fail", "ms": 110, "telemetry": {}, "evidence": {"http_status": 503, "error": "No available channel"}}]}
                return {"upstream_calls": 1, "results": [{"id": "fingerprint", "status": "pass", "ms": 180, "telemetry": {"ttfb_ms": 90}, "evidence": {"http_status": 200, "math_ok": True, "echo_ok": True, "returned_model": model}}]}
            if checks == ["tool"]:
                return {"upstream_calls": 1, "results": [{"id": "tool", "status": "pass", "ms": 160, "evidence": {}}]}
            raise AssertionError(checks)

        res = AP.probe_one_station(
            "retry.test",
            ua="UA",
            auth_entry={"username": "u", "password": "p"},
            req_factory=fake_req_factory,
            models_fetcher=lambda *a: (403, [], "HTTP 403"),  # /v1/models blocked -> must use /api/pricing!
            suite_runner=fake_suite,
        )
        self.assertTrue(put_calls and put_calls[0]["unlimited_quota"] is True)
        self.assertEqual(mint_groups, ["vip"])
        self.assertEqual(tried_models, [("ABCD", "deepseek-v4.1-flash"), ("ABCD", "deepseek-v4.1-flash"), ("ABCD", "gpt-4o-mini")])
        self.assertEqual(res["verdict"], "authentic")
        self.assertEqual(res["group"], "vip")
        self.assertEqual(res["model"], "gpt-4o-mini")

    def test_extract_allowed_groups_deprioritizes_non_chat_groups(self):
        pricing_doc = {
            "group_ratio": {"生图专用分组": 0.1, "NWSF生图": 0.2, "default": 1.0, "vip": 0.8},
            "usable_group": {"生图专用分组": "img", "NWSF生图": "img2", "default": "default", "vip": "vip"},
        }
        groups = AP._extract_allowed_groups(pricing_doc)
        self.assertEqual(groups[:2], ["vip", "default"])
        self.assertIn("生图专用分组", groups[2:])
        self.assertIn("NWSF生图", groups[2:])

    def test_stage1_email_collect_targets_yield_filter_and_probe_flow(self):
        import gzip
        import urllib.parse

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            raw = root / "raw"
            raw.mkdir()
            with gzip.open(raw / "yield.test.json.gz", "wt", encoding="utf-8") as fh:
                json.dump({"system": "new-api", "status": {"turnstile_check": False, "email_verification": True, "checkin_enabled": True}, "pricing": {"data": [{"model_name": "deepseek-v4.1-flash", "quota_type": 0, "model_ratio": 0.1}]}}, fh)
            with gzip.open(raw / "noyield.test.json.gz", "wt", encoding="utf-8") as fh:
                json.dump({"system": "new-api", "status": {"turnstile_check": False, "email_verification": True, "checkin_enabled": False}, "pricing": {"data": [{"model_name": "gpt-4o", "quota_type": 0, "model_ratio": 1.0}]}}, fh)

            old_raw, old_data, old_at = AP.R.RAW, AP.DATA, AP.R.AUTH_TARGETS
            try:
                AP.R.RAW = raw
                AP.DATA = root
                AP.R.AUTH_TARGETS = root / "missing.json"
                all_em = [t["domain"] for t in AP.collect_targets("stage1-email", include_done=True)]
                only_y = [t["domain"] for t in AP.collect_targets("stage1-email", include_done=True, yield_only=True)]
                self.assertEqual(set(all_em), {"yield.test", "noyield.test"})
                self.assertEqual(only_y, ["yield.test"])
            finally:
                AP.R.RAW, AP.DATA, AP.R.AUTH_TARGETS = old_raw, old_data, old_at

        email_cfg = {
            "mode": "email_mcp",
            "runtime_url": "http://127.0.0.1:3847",
            "token": "tok",
            "connection": "gmail",
            "email": "guozq777@gmail.com",
            "plus_alias": True,
        }

        class DummyRouter:
            def register_waiter(self, _r): pass
            def unregister_waiter(self, _r): pass
            def wait_code(self, _r, timeout_s=45.0):
                return "314159", []

        checked_in = {"done": False}

        def fake_email_req_factory(domain, ua, timeout):
            def _req(method, path, payload=None, extra=None):
                if path == "/api/status":
                    if "cap" in domain:
                        return 200, {"success": True, "data": {"turnstile_check": True, "email_verification": True}}, ""
                    return 200, {"success": True, "data": {"system_name": "MailRelay", "turnstile_check": False, "email_verification": True, "checkin_enabled": True}}, ""
                if path.startswith("/api/verification"):
                    return 200, {"success": True}, ""
                if path == "/api/user/register":
                    self.assertEqual(payload["verification_code"], "314159")
                    self.assertIn("+obs", payload["email"])
                    return 200, {"success": True}, ""
                if path == "/api/user/login":
                    return 200, {"success": True, "data": {"user": {"id": 3}, "access_token": "eyJ_OK"}}, ""
                if path == "/api/user/self":
                    return 200, {"success": True, "data": {"id": 3, "quota": 100000 if checked_in["done"] else 0, "group": "default"}}, ""
                if path == "/api/user/checkin":
                    checked_in["done"] = True
                    return 200, {"success": True}, ""
                if path == "/api/token/" and method == "POST":
                    return 200, {"success": True, "data": {"id": 5, "key": "sk-MAIL_OBS_KEY_0123456789ABCDEFGH"}}, ""
                if path == "/api/user/logout":
                    return 200, {"success": True}, ""
                return 200, {"success": True, "data": {"items": []}}, ""
            return _req

        def fake_suite(base_url, api_key, model, protocol="auto", checks=None, **kw):
            if checks == ["fingerprint"]:
                return {"upstream_calls": 1, "results": [{"id": "fingerprint", "status": "pass", "ms": 120, "telemetry": {"ttfb_ms": 60}, "evidence": {"http_status": 200, "math_ok": True, "echo_ok": True, "returned_model": model}}]}
            return {"upstream_calls": 1, "results": [{"id": "tool", "status": "pass", "ms": 110, "evidence": {}}]}

        res_cap = AP.probe_one_station(
            "cap.test", ua="UA", email_cfg=email_cfg, email_router=DummyRouter(), req_factory=fake_email_req_factory,
        )
        self.assertEqual(res_cap["status"], "skip_gate")

        res_ok = AP.probe_one_station(
            "mailok.test",
            ua="UA",
            email_cfg=email_cfg,
            email_router=DummyRouter(),
            req_factory=fake_email_req_factory,
            models_fetcher=lambda *a: (200, ["deepseek-v4.1-flash"], ""),
            suite_runner=fake_suite,
        )
        self.assertEqual(res_ok["verdict"], "authentic")
        self.assertEqual(res_ok["account"]["email_inbox"], "gmail")

    def test_sub2api_open_and_email_probe_with_group_binding_and_catalog(self):
        bound = {"gid": None}
        calls: list[tuple[str, str]] = []

        def fake_sub_req_factory(domain, ua, timeout, base_origin=None):
            def _req(method, path, payload=None, extra=None):
                calls.append((method, path))
                if path == "/api/v1/settings/public":
                    if "gate" in domain:
                        return 200, {"code": 0, "data": {"registration_enabled": True, "turnstile_enabled": True}}, ""
                    if "mail" in domain:
                        return 200, {"code": 0, "data": {"site_name": "SubMail", "registration_enabled": True, "email_verify_enabled": True, "turnstile_enabled": False}}, ""
                    return 200, {"code": 0, "data": {"site_name": "SubOpen", "registration_enabled": True, "email_verify_enabled": False, "turnstile_enabled": False, "model_plaza_enabled": False}}, ""
                if path == "/api/v1/auth/send-verify-code":
                    return 200, {"code": 0, "data": {}}, ""
                if path == "/api/v1/auth/register":
                    return 200, {"code": 0, "data": {"access_token": "eyJ_SUB_REG_JWT_0123456789ABCDEF", "refresh_token": "rt_sub", "user": {"id": 88}}}, ""
                if path == "/api/v1/auth/me":
                    bal = 1.0 if len([c for c in calls if c[1] == "/api/v1/auth/me"]) == 1 else 0.95
                    return 200, {"code": 0, "data": {"id": 88, "email": "u@qq.com", "balance": bal}}, ""
                if path == "/api/v1/subscriptions/active":
                    return 200, {"code": 0, "data": []}, ""
                if path == "/api/v1/groups/available":
                    return 200, {"code": 0, "data": [
                        {"id": 10, "name": "deepseek-vip", "platform": "deepseek", "rate_multiplier": 0.5, "status": "active"},
                        {"id": 11, "name": "openai-img", "platform": "openai", "rate_multiplier": 1.0, "status": "active"},
                    ]}, ""
                if path.startswith("/api/v1/keys") and method == "GET":
                    return 200, {"code": 0, "data": {"items": []}}, ""
                if path == "/api/v1/keys" and method == "POST":
                    bound["gid"] = payload.get("group_id")
                    return 200, {"code": 0, "data": {"id": 201, "name": payload.get("name"), "key": "sk-SUB2API_TEST_KEY_0123456789ABCDEF", "group_id": bound["gid"]}}, ""
                if path == "/api/v1/keys/201" and method == "PUT":
                    bound["gid"] = payload.get("group_id")
                    return 200, {"code": 0, "data": {"id": 201, "group_id": bound["gid"]}}, ""
                if path == "/api/v1/auth/logout":
                    return 502, None, "HTTP 502"  # non-fatal upstream 502 must not fail probe
                return 404, {}, "HTTP 404"
            return _req

        def fake_models_by_group(base_url, api_key, ua, timeout):
            self.assertEqual(api_key, "sk-SUB2API_TEST_KEY_0123456789ABCDEF")
            if bound["gid"] is None:
                return 403, [], "HTTP 403"
            if bound["gid"] == 10:
                return 200, ["deepseek-v4.1-flash", "deepseek-chat"], ""
            if bound["gid"] == 11:
                return 200, ["gpt-5.4-mini", "qwen-image-2.1"], ""
            return 200, [], ""

        suite_calls: list[tuple[Any, str, Any]] = []

        def fake_suite(base_url, api_key, model, protocol="auto", checks=None, **kw):
            suite_calls.append((bound["gid"], model, checks))
            if checks == ["fingerprint"]:
                return {"upstream_calls": 1, "results": [{"id": "fingerprint", "status": "pass", "ms": 140, "telemetry": {"ttfb_ms": 70}, "evidence": {"http_status": 200, "math_ok": True, "echo_ok": True, "returned_model": model}}]}
            if checks == ["tool"]:
                return {"upstream_calls": 1, "results": [{"id": "tool", "status": "pass", "ms": 120, "evidence": {}}]}
            raise AssertionError(checks)

        res_gate = AP.probe_one_station("subgate.test", ua="UA", raw_snap={"system": "sub2api"}, req_factory=fake_sub_req_factory)
        self.assertEqual(res_gate["status"], "skip_gate")
        self.assertIn("turnstile_or_captcha", res_gate["reason"])

        res = AP.probe_one_station(
            "subopen.test",
            ua="UA",
            raw_snap={"system": "sub2api", "gateway_url": "https://api.subopen.test"},
            req_factory=fake_sub_req_factory,
            models_fetcher=fake_models_by_group,
            suite_runner=fake_suite,
        )
        self.assertEqual(res["verdict"], "authentic")
        self.assertEqual(res["group"], "deepseek-vip")
        self.assertEqual(res["model"], "deepseek-v4.1-flash")
        self.assertEqual(res["quota"], 500000)
        self.assertEqual(res["metrics"]["quota_delta"], 25000)
        self.assertEqual(suite_calls[0][0], 10)  # key bound to deepseek group before probe
        self.assertIn(("POST", "/api/v1/auth/logout"), calls)
        self.assertEqual(res["catalog"]["model_count"], 4)
        self.assertIn("qwen-image-2.1", res["catalog"]["models"])
        self.assertIn("deepseek", res["catalog"]["families"])
        cat_txt = json.dumps(res["catalog"], ensure_ascii=False)
        self.assertNotIn("sk-SUB2API", cat_txt)
        self.assertNotIn("eyJ_", cat_txt)
        self.assertNotIn(res["account"]["password"], cat_txt)

        # Email-verified Sub2API in catalog-only mode: skips suite_runner completely
        class DummyRouter:
            def register_waiter(self, _r, **_kw): pass
            def unregister_waiter(self, _r): pass
            def wait_code(self, _r, timeout_s=45.0):
                return "654321", []

        email_cfg = {
            "mode": "email_mcp", "runtime_url": "http://127.0.0.1:3847", "token": "t",
            "connection": "gmail", "email": "obs@gmail.com", "plus_alias": True,
        }
        before_suite = len(suite_calls)
        res_em = AP.probe_one_station(
            "submail.test",
            ua="UA",
            raw_snap={"system": "sub2api"},
            email_cfg=email_cfg,
            email_router=DummyRouter(),
            catalog_only=True,
            req_factory=fake_sub_req_factory,
            models_fetcher=fake_models_by_group,
            suite_runner=fake_suite,
        )
        self.assertEqual(res_em["status"], "catalog_collected")
        self.assertEqual(len(suite_calls), before_suite)
        self.assertEqual(res_em["catalog"]["model_count"], 4)

    def test_closed_zero_quota_newapi_collects_catalog_and_persists_cleanly(self):
        def fake_closed_req(domain, ua, timeout):
            def _req(method, path, payload=None, extra=None):
                if path == "/api/status":
                    return 401, {"success": False}, "HTTP 401"
                if path == "/api/user/login":
                    return 200, {"success": True, "data": {"id": 2, "access_token": "eyJ_SECRET_TOKEN_XYZ.ABC.DEF"}}, ""
                if path == "/api/user/self":
                    return 200, {"success": True, "data": {"id": 2, "quota": 0, "group": "default"}}, ""
                if path == "/api/pricing":
                    return 401, {"success": False}, "HTTP 401"
                if path == "/api/user/self/groups":
                    return 200, {"success": True, "data": {"default": {"ratio": 1.0}}}, ""
                if path == "/api/token/" and method == "POST":
                    return 200, {"success": True, "data": {"id": 7, "key": "sk-CLOSED_READONLY_KEY_0123456789ABCDEF"}}, ""
                if path == "/api/user/logout":
                    return 200, {"success": True}, ""
                return 200, {"success": True, "data": {"items": []}}, ""
            return _req

        res = AP.probe_one_station(
            "closed-zero.test",
            ua="UA",
            auth_entry={"username": "u", "password": "secret_password_999"},
            raw_snap=None,  # no Stage 1 pricing
            req_factory=fake_closed_req,
            models_fetcher=lambda *a: (200, ["claude-sonnet-5-5", "gpt-4o-mini", "qwen-image-2.1"], ""),
            suite_runner=lambda *a, **kw: (_ for _ in ()).throw(AssertionError("should not probe chat at quota=0")),
        )
        self.assertEqual(res["status"], "catalog_collected")
        self.assertEqual(res["catalog"]["model_count"], 3)
        self.assertIn("qwen-image-2.1", res["catalog"]["models"])
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            AP.save_closed_catalog({"updated_at": "2026-12-04T00:00:00+00:00", "stations": {"closed-zero.test": res["catalog"]}}, data_dir=d)
            loaded = AP.load_closed_catalog(data_dir=d)
            self.assertEqual(loaded["stations"]["closed-zero.test"]["model_count"], 3)
            raw_txt = (d / "closed-catalog.json").read_text(encoding="utf-8")
            self.assertNotIn("sk-CLOSED", raw_txt)
            self.assertNotIn("secret_password_999", raw_txt)
            self.assertNotIn("eyJ_SECRET", raw_txt)

    def test_collect_targets_includes_sub2api_and_closed_sources(self):
        import gzip

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            raw = root / "raw"
            raw.mkdir()
            with gzip.open(raw / "s2.test.json.gz", "wt", encoding="utf-8") as fh:
                json.dump({"system": "sub2api", "status": {"register_enabled": True, "turnstile_check": False, "email_verification": False}, "pricing": {"data": [{"model_name": "m1"}]}}, fh)
            (root / "auth.local.json").write_text(json.dumps({
                "sub_email.test": {"system": "sub2api", "email": "a@qq.com", "password": "pw"},
            }), encoding="utf-8")
            (root / "sub2api-auth-audit.json").write_text(json.dumps({"stations": {
                "c_sub.test": {"ok": True, "gate": "open_no_verify", "gateway_url": "https://api.c_sub.test", "site_name": "CSub"},
                "c_sub_em.test": {"ok": True, "gate": "email_only_no_turnstile", "gateway_url": "https://c_sub_em.test", "site_name": "CSubMail"},
            }}), encoding="utf-8")
            (root / "closed-auth-audit.json").write_text(json.dumps({"stations": {
                "c_new.test": {"status_http": 200, "gate": "open_no_verify", "site_name": "CNew"},
                "c_new_done.test": {"status_http": 200, "gate": "open_no_verify", "site_name": "CDone"},
            }}), encoding="utf-8")
            AP.save_closed_catalog({"updated_at": AP.R.now_iso(), "stations": {
                "c_new_done.test": {"domain": "c_new_done.test", "collected_at": AP.R.now_iso(), "model_count": 5, "models": ["gpt-4o-mini"]},
            }}, data_dir=root)

            old_raw, old_data, old_at, old_cc = AP.R.RAW, AP.DATA, AP.R.AUTH_TARGETS, AP.CLOSED_CATALOG
            try:
                AP.R.RAW = raw
                AP.DATA = root
                AP.R.AUTH_TARGETS = root / "auth.local.json"
                AP.CLOSED_CATALOG = root / "closed-catalog.json"
                t_at = [t["domain"] for t in AP.collect_targets("auth-targets", include_done=True)]
                self.assertEqual(t_at, ["sub_email.test"])
                t_s1 = [t["domain"] for t in AP.collect_targets("stage1-open", include_done=True)]
                self.assertEqual(t_s1, ["s2.test"])
                t_co = [t["domain"] for t in AP.collect_targets("closed-open", catalog_only=True)]
                self.assertEqual(set(t_co), {"c_sub.test", "c_new.test"})
                t_co_force = [t["domain"] for t in AP.collect_targets("closed-open", include_done=True, catalog_only=True)]
                self.assertIn("c_new_done.test", t_co_force)
                t_ce = [t["domain"] for t in AP.collect_targets("closed-email", include_done=True)]
                self.assertEqual(t_ce, ["c_sub_em.test"])
            finally:
                AP.R.RAW, AP.DATA, AP.R.AUTH_TARGETS, AP.CLOSED_CATALOG = old_raw, old_data, old_at, old_cc

    def test_sub2api_zero_balance_falls_back_to_auth_model_plaza(self):
        def fake_req_plaza(domain, ua, timeout, base_origin=None):
            def _req(method, path, payload=None, extra=None):
                if path == "/api/v1/settings/public":
                    return 200, {"code": 0, "data": {"registration_enabled": True, "model_plaza_enabled": True, "model_plaza_require_auth": True}}, ""
                if path == "/api/v1/auth/login":
                    return 200, {"code": 0, "data": {"access_token": "eyJ_OK_PLAZA_0123456789"}}, ""
                if path == "/api/v1/auth/me":
                    return 200, {"code": 0, "data": {"id": 5, "balance": 0}}, ""
                if path == "/api/v1/subscriptions/active":
                    return 200, {"code": 0, "data": []}, ""
                if path == "/api/v1/groups/available":
                    return 200, {"code": 0, "data": [{"id": 1, "name": "default", "platform": "openai", "rate_multiplier": 1.0}]}, ""
                if path.startswith("/api/v1/keys") and method == "GET":
                    return 200, {"code": 0, "data": {"items": [{"id": 9, "name": "radar-probe", "key": "sk-SUB_ZERO_KEY_0123456789ABCDEF", "group_id": 1, "status": "active"}]}}, ""
                if path == "/api/v1/model-plaza":
                    return 200, {"code": 0, "data": {"groups": [{"id": 1, "name": "default", "models": [{"model_id": "qwen-image-2.1"}, {"model_id": "deepseek-v4.1-flash"}]}]}}, ""
                if path == "/api/v1/auth/logout":
                    return 200, {"code": 0}, ""
                return 404, {}, "HTTP 404"
            return _req

        res = AP.probe_one_station(
            "plaza0.test",
            ua="UA",
            auth_entry={"system": "sub2api", "email": "u@qq.com", "password": "pw"},
            catalog_only=True,
            req_factory=fake_req_plaza,
            models_fetcher=lambda *a: (402, [], "HTTP 402"),
        )
        self.assertEqual(res["status"], "catalog_collected")
        self.assertEqual(res["catalog"]["model_count"], 2)
        self.assertEqual(res["catalog"]["source"], "authenticated_sub2api_plaza")
        self.assertIn("qwen-image-2.1", res["catalog"]["models"])

    def test_collect_targets_prioritizes_high_traffic_stage1_open_stations(self):
        import gzip
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            raw = root / "raw"
            raw.mkdir()
            for d in ("obscure-old.test", "popular-relay.test"):
                snap = {"system": "new-api", "status": {"turnstile_check": False, "email_verification": False},
                        "pricing": {"data": [{"model_name": "gpt-4o", "quota_type": 0, "model_ratio": 1}]}}
                with gzip.open(raw / f"{d}.json.gz", "wt", encoding="utf-8") as fh:
                    json.dump(snap, fh)
            (root / "intel.json").write_text(json.dumps({
                "obscure-old.test": {"domain_age_days": 2000},
                "popular-relay.test": {"domain_age_days": 300, "tranco_rank": 350000},
            }), encoding="utf-8")
            old_raw, old_data, old_at, old_cc = AP.R.RAW, AP.DATA, AP.R.AUTH_TARGETS, AP.CLOSED_CATALOG
            try:
                AP.R.RAW = raw
                AP.DATA = root
                AP.R.AUTH_TARGETS = root / "missing-auth.json"
                AP.CLOSED_CATALOG = root / "closed-catalog.json"
                order = [t["domain"] for t in AP.collect_targets("stage1-open", include_done=True)]
                self.assertEqual(order, ["popular-relay.test", "obscure-old.test"])
            finally:
                AP.R.RAW, AP.DATA, AP.R.AUTH_TARGETS, AP.CLOSED_CATALOG = old_raw, old_data, old_at, old_cc


if __name__ == "__main__":
    unittest.main()
