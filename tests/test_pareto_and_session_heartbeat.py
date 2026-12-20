"""Offline unit tests for pareto_convergence.py & session_pricing_heartbeat.py."""
from __future__ import annotations

import gzip
import json
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import Mock
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import pareto_convergence as PC  # noqa: E402
import session_pricing_heartbeat as SH  # noqa: E402


class ParetoConvergenceTests(unittest.TestCase):
    def test_splits_session_backfill_oauth_fastlane_and_long_tail(self):
        rows = [
            {
                "domain": "logged-closed.test",
                "system_type": "new-api",
                "auth_gate": "turnstile_or_captcha",
                "status": "LOGGED_IN",
                "priority": 100,
                "models_count": 0,
                "groups_count": 0,
                "proxy_port": 17039,
                "session_saved": 1,
                "has_cookies": 1,
                "has_token": 0,
                "has_api_key": 1,
                "last_verified_at": None,
                "updated_at": None,
            },
            {
                "domain": "turnstile-with-gh.test",
                "system_type": "new-api",
                "auth_gate": "turnstile_or_captcha",
                "status": "PENDING_SEMI_AUTO",
                "priority": 200,
                "models_count": 0,
                "groups_count": 0,
                "proxy_port": 0,
                "session_saved": 0,
                "has_cookies": 0,
                "has_token": 0,
                "has_api_key": 0,
                "last_verified_at": None,
                "updated_at": None,
            },
            {
                "domain": "high-closed.test",
                "system_type": "new-api",
                "auth_gate": "turnstile_or_captcha",
                "status": "PENDING_SEMI_AUTO",
                "priority": 50,
                "models_count": 0,
                "groups_count": 0,
                "proxy_port": 0,
                "session_saved": 0,
                "has_cookies": 0,
                "has_token": 0,
                "has_api_key": 0,
                "last_verified_at": None,
                "updated_at": None,
            },
            {
                "domain": "tail-closed.test",
                "system_type": "custom-relay",
                "auth_gate": "custom_panel",
                "status": "PENDING_SEMI_AUTO",
                "priority": 2000,
                "models_count": 0,
                "groups_count": 0,
                "proxy_port": 0,
                "session_saved": 0,
                "has_cookies": 0,
                "has_token": 0,
                "has_api_key": 0,
                "last_verified_at": None,
                "updated_at": None,
            },
        ]
        raw_index = {
            "turnstile-with-gh.test": {
                "fetched_at": "2026-12-16T00:00:00+00:00",
                "pricing_count": 0,
                "oauth_providers": ["github"],
            }
        }
        biz_map = {
            "high-closed.test": {"domain_age_days": "420", "telegram": "https://t.me/x", "docs_urls": "https://docs.x"}
        }
        states_map = {"high-closed.test": {"state": "ACTIVE_LIGHT", "consec_fail": 0}}

        plan = PC.build_convergence_plan(
            rows,
            raw_index,
            states_map,
            biz_map,
            top_closed_n=1,
            now=datetime(2026, 12, 16, 8, 0, tzinfo=timezone.utc),
        )
        s = plan["summary"]
        self.assertEqual(s["session_backfill_total"], 1)
        self.assertEqual(s["oauth_fastlane_total"], 1)
        self.assertEqual(s["oauth_from_turnstile_or_email_queue"], 1)
        self.assertEqual(s["top_closed_semi_auto_total"], 1)
        self.assertEqual(s["long_tail_price_undisclosed_total"], 1)
        self.assertEqual(plan["top_closed_semi_auto"][0]["domain"], "high-closed.test")
        self.assertEqual(plan["long_tail_sample"][0]["domain"], "tail-closed.test")


class SessionPricingHeartbeatTests(unittest.TestCase):
    def test_backfills_newapi_pricing_with_session_and_redacts_secrets(self):
        token = "tok-" + uuid4().hex
        cookie_val = "sess-" + uuid4().hex
        row = {
            "domain": "api.closed.test",
            "system_type": "new-api",
            "user_id": "42",
            "access_token": token,
            "cookies_json": json.dumps([{"name": "session", "value": cookie_val, "domain": ".closed.test", "path": "/"}]),
            "proxy_port": 17039,
        }
        responses = [
            (200, json.dumps({"success": True, "data": {"id": 42, "username": "u1"}})),
            (
                200,
                json.dumps(
                    {
                        "success": True,
                        "data": [{"model_name": "gpt-4o", "quota_type": 0, "model_ratio": 1.25, "completion_ratio": 4.0}],
                        "group_ratio": {"default": 1.0},
                    }
                ),
            ),
            (200, json.dumps({"success": True, "data": {"system_name": "ClosedDemo", "github_oauth": True}})),
        ]
        req = Mock(side_effect=responses)
        with tempfile.TemporaryDirectory() as tmp:
            raw_dir = Path(tmp) / "raw"
            res = SH.probe_one_station(
                row,
                raw_dir=raw_dir,
                proxy_mode="bound",
                fallback_proxy=None,
                timeout=5.0,
                backfill_raw=True,
                refresh_existing_pricing=True,
                request=req,
            )
            self.assertEqual(res["session_state"], "ok")
            self.assertTrue(res["raw_backfilled"])
            self.assertEqual(res["pricing_rows"], 1)
            gz = raw_dir / "api.closed.test.json.gz"
            self.assertTrue(gz.is_file())
            txt = gzip.decompress(gz.read_bytes()).decode("utf-8")
            self.assertNotIn(token, txt)
            self.assertNotIn(cookie_val, txt)
            snap = json.loads(txt)
            self.assertEqual(snap["source"], "session_heartbeat_backfill")
            self.assertEqual(snap["pricing"]["data"][0]["model_name"], "gpt-4o")

    def test_newapi_v2_refresh_cookie_unlocks_expired_jwt(self):
        import base64
        hdr = base64.urlsafe_b64encode(b'{"alg":"HS256"}').decode().rstrip("=")
        pay = base64.urlsafe_b64encode(b'{"exp":1000000}').decode().rstrip("=")
        expired_jwt = f"{hdr}.{pay}.sig"
        refresh_val = "rfr-" + uuid4().hex
        fresh_tok = "fresh-" + uuid4().hex
        row = {
            "domain": "v2.closed.test",
            "system_type": "new-api",
            "user_id": "77",
            "access_token": expired_jwt,
            "cookies_json": json.dumps([{"name": "new_api_refresh", "value": refresh_val, "domain": "v2.closed.test", "path": "/api/user/auth"}]),
            "proxy_port": 17039,
        }
        calls = []

        def fake_req(url, headers, proxy, timeout, method="GET", body_bytes=None):
            calls.append((method, url))
            if url.endswith("/api/user/auth/refresh"):
                return 200, json.dumps({"success": True, "data": {"access_token": fresh_tok}})
            if url.endswith("/api/user/self"):
                return 200, json.dumps({"success": True, "data": {"id": 77, "username": "u77"}})
            if url.endswith("/api/pricing"):
                return 200, json.dumps({"data": [{"model_name": "claude-sonnet-4", "quota_type": 0, "model_ratio": 1.5, "completion_ratio": 5.0}]})
            if url.endswith("/api/status"):
                return 200, json.dumps({"system_name": "V2Closed"})
            return 404, ""

        with tempfile.TemporaryDirectory() as tmp:
            raw_dir = Path(tmp) / "raw"
            res = SH.probe_one_station(
                row,
                raw_dir=raw_dir,
                proxy_mode="bound",
                fallback_proxy=None,
                timeout=5.0,
                backfill_raw=True,
                refresh_existing_pricing=True,
                request=fake_req,
            )
            self.assertEqual(res["session_state"], "ok_refreshed")
            self.assertTrue(res["raw_backfilled"])
            self.assertEqual(calls[0], ("POST", "https://v2.closed.test/api/user/auth/refresh"))
            txt = gzip.decompress((raw_dir / "v2.closed.test.json.gz").read_bytes()).decode("utf-8")
            self.assertNotIn(refresh_val, txt)
            self.assertNotIn(fresh_tok, txt)

    def test_expired_jwt_without_refresh_returns_zero_call_state(self):
        import base64
        hdr = base64.urlsafe_b64encode(b'{"alg":"HS256"}').decode().rstrip("=")
        pay = base64.urlsafe_b64encode(b'{"exp":1000000}').decode().rstrip("=")
        expired_jwt = f"{hdr}.{pay}.sig"
        row = {
            "domain": "sub-exp.test",
            "system_type": "sub2api",
            "access_token": expired_jwt,
            "cookies_json": "[]",
            "local_storage_json": "{}",
            "proxy_port": 17039,
        }
        req = Mock()
        with tempfile.TemporaryDirectory() as tmp:
            res = SH.probe_one_station(
                row,
                raw_dir=Path(tmp) / "raw",
                proxy_mode="none",
                fallback_proxy=None,
                timeout=5.0,
                backfill_raw=True,
                refresh_existing_pricing=False,
                request=req,
            )
            self.assertEqual(res["session_state"], "jwt_expired_no_refresh")
            self.assertEqual(req.call_count, 0)

    def test_stops_immediately_on_turnstile_and_401(self):
        row = {
            "domain": "shielded.test",
            "system_type": "sub2api",
            "access_token": "jwt-" + uuid4().hex,
            "cookies_json": "[]",
            "proxy_port": 17039,
        }
        with tempfile.TemporaryDirectory() as tmp:
            raw_dir = Path(tmp) / "raw"
            for code, body, expected in [
                (403, "Just a moment... cf-turnstile", "challenge_stop"),
                (401, "", "auth_expired"),
                (302, "", "redirect_stop"),
            ]:
                req = Mock(return_value=(code, body))
                res = SH.probe_one_station(
                    row,
                    raw_dir=raw_dir,
                    proxy_mode="none",
                    fallback_proxy=None,
                    timeout=5.0,
                    backfill_raw=True,
                    refresh_existing_pricing=False,
                    request=req,
                )
                self.assertEqual(res["session_state"], expected)
                self.assertEqual(req.call_count, 1)

    def test_relogin_backfills_zero_captcha_sub2api_catalog_pricing_and_skips_turnstile(self):
        import base64
        hdr = base64.urlsafe_b64encode(b'{"alg":"HS256"}').decode().rstrip("=")
        pay = base64.urlsafe_b64encode(b'{"exp":1000000}').decode().rstrip("=")
        expired_jwt = f"{hdr}.{pay}.sig"
        fresh_tok = "tok_fresh_relog_" + uuid4().hex
        calls = []

        def fake_req(url, req_headers, proxy, timeout, *, method="GET", body_bytes=None):
            calls.append((method, url))
            if url.endswith("/api/v1/auth/login"):
                return 200, json.dumps({"code": 0, "data": {"access_token": fresh_tok}})
            if url.endswith("/api/v1/auth/me"):
                return 200, json.dumps({"code": 0, "data": {"id": 99, "username": "u99"}})
            if url.endswith("/api/v1/model-plaza"):
                return 404, '{"code":404,"message":"Model plaza is not enabled"}'
            if url.endswith("/api/v1/pricing/models"):
                return 200, json.dumps({
                    "code": 0,
                    "data": {
                        "currency": "USD",
                        "pricing_basis": "billing",
                        "catalog": [
                            {
                                "platform": "openai",
                                "models": [{"model": "gpt-6-astra", "price": {"input_per_m": 1.0, "output_per_m": 5.0}}],
                            }
                        ],
                    },
                })
            if url.endswith("/api/v1/settings/public"):
                return 200, json.dumps({"code": 0, "data": {"site_name": "Sub2Cat"}})
            return 404, ""

        with tempfile.TemporaryDirectory() as tmp:
            raw_dir = Path(tmp) / "raw"
            # Turnstile account must NEVER call login
            row_ts = {
                "domain": "cap-sub.test",
                "system_type": "sub2api",
                "auth_gate": "turnstile_or_captcha",
                "username": "u@qq.com",
                "password": "PassWord123!",
                "access_token": expired_jwt,
                "cookies_json": "[]",
            }
            req_ts = Mock()
            res_ts = SH.probe_one_station(
                row_ts, raw_dir=raw_dir, proxy_mode="none", fallback_proxy=None,
                timeout=5.0, backfill_raw=True, refresh_existing_pricing=False, relogin=True, request=req_ts,
            )
            self.assertEqual(res_ts["session_state"], "jwt_expired_no_refresh")
            self.assertEqual(req_ts.call_count, 0)

            # Open no-captcha account relogs in cleanly and writes redacted data/raw
            row_open = {
                "domain": "open-sub.test",
                "system_type": "sub2api",
                "auth_gate": "open_no_verify",
                "username": "u@qq.com",
                "password": "PassWord123!",
                "access_token": expired_jwt,
                "cookies_json": "[]",
            }
            res_open = SH.probe_one_station(
                row_open, raw_dir=raw_dir, proxy_mode="none", fallback_proxy=None,
                timeout=5.0, backfill_raw=True, refresh_existing_pricing=False, relogin=True, request=fake_req,
            )
            self.assertEqual(res_open["session_state"], "ok_refreshed")
            self.assertTrue(res_open["raw_backfilled"])
            self.assertEqual(res_open["pricing_rows"], 1)
            txt = gzip.decompress((raw_dir / "open-sub.test.json.gz").read_bytes()).decode("utf-8")
            self.assertNotIn("PassWord123!", txt)
            self.assertNotIn(fresh_tok, txt)


class Gmail2ApiOtpIsolationTests(unittest.TestCase):
    def test_generic_email_verify_titles_never_cross_match_other_sites(self):
        relay_vault_dir = Path(__file__).resolve().parents[1] / "tools" / "relay_vault"
        if not (relay_vault_dir / "gmail2api.py").is_file():
            self.skipTest("local-only tools/relay_vault/gmail2api.py is gitignored and not present")
        sys.path.insert(0, str(relay_vault_dir))
        import gmail2api as G2A  # noqa: E402
        import time

        now = time.time()
        svc = G2A.Gmail2ApiService()
        svc.messages = [
            {
                "id": "m_meta",
                "from": '"Meta AI Hub" <no-reply@meta-aihub.com>',
                "to": "guozq777@gmail.com",
                "subject": "[Meta AI Hub] Email verification code",
                "snippet": "Your verification code is 486005",
                "otp": "486005",
                "ts": now - 5,
            },
            {
                "id": "m_hubway",
                "from": '"hubway" <wangzichao0426@gmail.com>',
                "to": "guozq777@gmail.com",
                "subject": "[HUBWAY] Email verification code",
                "snippet": "Your verification code is 102102",
                "otp": "102102",
                "ts": now - 12,
            },
            {
                "id": "m_codex",
                "from": "专业代理 <codex_api@163.com>",
                "to": "guozq777@gmail.com",
                "subject": "[专业代理] Email verification code",
                "snippet": "Your verification code is 381148",
                "otp": "381148",
                "ts": now - 15,
            },
            {
                "id": "m_mwapi",
                "from": '"no_reply" <admin@12141125.brevosend.com>',
                "to": "guozq777@gmail.com",
                "subject": "[MWAPI] Email verification code",
                "snippet": "Your verification code is 622692",
                "otp": "622692",
                "ts": now - 20,
            },
        ]

        hit_hubway = svc.find_otp(
            alias_email="guozq777@gmail.com",
            domain="hubway.cc",
            system_name="HUBWAY",
            site_title="Email Verification - Sub2API",
            since_ts=now - 60,
        )
        self.assertIsNotNone(hit_hubway)
        self.assertEqual(hit_hubway["otp"], "102102")

        hit_mwapi = svc.find_otp(
            alias_email="guozq777@gmail.com",
            domain="api.mwapi.dev",
            system_name="MWAPI",
            site_title="Email Verification",
            since_ts=now - 60,
        )
        self.assertIsNotNone(hit_mwapi)
        self.assertEqual(hit_mwapi["otp"], "622692")

        hit_meta = svc.find_otp(
            alias_email="guozq777@gmail.com",
            domain="meta-aihub.com",
            system_name="",
            site_title="Verify Email - Meta AI Hub",
            since_ts=now - 60,
        )
        self.assertIsNotNone(hit_meta)
        self.assertEqual(hit_meta["otp"], "486005")

        # Never fall back to grabbing an unrelated site's OTP when own email hasn't arrived!
        miss_flux = svc.find_otp(
            alias_email="guozq777@gmail.com",
            domain="fluxionai.world",
            system_name="Sidrune AI",
            site_title="Verify Email - Sidrune AI",
            since_ts=now - 60,
        )
        self.assertIsNone(miss_flux)


if __name__ == "__main__":
    unittest.main()
