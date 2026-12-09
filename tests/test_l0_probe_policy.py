"""Unit tests for L0 GET-first probe cascade, semantic classifier & anti-ban policy."""
from __future__ import annotations

import json
import os
import random
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import l0_probe_policy as L0  # noqa: E402


class L0ProbePolicyTests(unittest.TestCase):
    def test_cascade_order_constant(self):
        self.assertEqual(
            L0.L0_CASCADE,
            (
                "GET /api/status",
                "GET /v1/models",
                "GET /api/pricing",
                "POST /v1/chat/completions",
            ),
        )

    def test_get_first_short_circuit_stops_on_api_status_without_post(self):
        calls: list[tuple[str, str]] = []

        def fake_requester(method, url, headers, payload, proxy, timeout_s):
            calls.append((method, url))
            if url.endswith("/api/status"):
                return (
                    200,
                    json.dumps({"success": True, "data": {"system_name": "New API", "version": "v0.10.0"}}),
                    "application/json; charset=utf-8",
                    "",
                )
            raise AssertionError(f"Should have short-circuited before calling {method} {url}")

        res = L0.run_l0_cascade_probe(
            "demo.relay.example",
            requester=fake_requester,
            proxy_pool="http://res1.proxy.local:8080,http://res2.proxy.local:8080",
        )
        self.assertEqual(calls, [("GET", "https://demo.relay.example/api/status")])
        self.assertEqual(res.category, "alive_protocol")
        self.assertTrue(res.alive)
        self.assertFalse(res.is_dead)
        self.assertEqual(res.decided_by, "GET /api/status")
        self.assertFalse(res.post_attempted)

    def test_get_cascade_short_circuits_on_v1_models_401_json_without_post(self):
        calls: list[tuple[str, str]] = []

        def fake_requester(method, url, headers, payload, proxy, timeout_s):
            calls.append((method, url))
            if url.endswith("/api/status"):
                return (404, "404 page not found", "text/plain", "")
            if url.endswith("/v1/models"):
                return (
                    401,
                    json.dumps({"error": {"message": "Invalid API key provided", "type": "invalid_request_error"}}),
                    "application/json",
                    "",
                )
            raise AssertionError(f"Should not reach {method} {url}")

        res = L0.run_l0_cascade_probe(
            "openai-gw.example",
            requester=fake_requester,
            proxy_pool=["http://res1.proxy.local:8080"],
        )
        self.assertEqual(
            calls,
            [
                ("GET", "https://openai-gw.example/api/status"),
                ("GET", "https://openai-gw.example/v1/models"),
            ],
        )
        self.assertEqual(res.category, "alive_protocol")
        self.assertTrue(res.alive)
        self.assertFalse(res.post_attempted)
        self.assertEqual(res.decided_by, "GET /v1/models")

    def test_semantic_http_status_classification(self):
        # 401 OpenAI JSON -> alive_protocol
        c_401 = L0.classify_http_probe(
            "GET",
            401,
            '{"error":{"message":"Incorrect API key provided","type":"invalid_request_error"}}',
            "application/json",
        )
        self.assertEqual(c_401.category, "alive_protocol")
        self.assertTrue(c_401.alive)
        self.assertFalse(c_401.is_dead)

        # 400 Anthropic JSON -> alive_protocol
        c_400 = L0.classify_http_probe(
            "POST",
            400,
            '{"type":"error","error":{"type":"invalid_request_error","message":"model is required"}}',
            "application/json",
        )
        self.assertEqual(c_400.category, "alive_protocol")
        self.assertTrue(c_400.alive)

        # 422 JSON -> alive_protocol
        c_422 = L0.classify_http_probe(
            "POST",
            422,
            '{"detail":[{"msg":"field required","type":"value_error.missing"}]}',
            "application/json",
        )
        self.assertEqual(c_422.category, "alive_protocol")
        self.assertTrue(c_422.alive)

        # 403 Cloudflare JS challenge HTML -> waf_blocked (NEVER dead!)
        cf_html = (
            "<!DOCTYPE html><html><head><title>Just a moment...</title></head>"
            "<body><div id='cf-browser-verification'>Checking your browser before accessing...</div>"
            "<script src='/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1'></script></body></html>"
        )
        c_waf = L0.classify_http_probe("GET", 403, cf_html, "text/html; charset=UTF-8")
        self.assertEqual(c_waf.category, "waf_blocked")
        self.assertFalse(c_waf.is_dead)
        self.assertIsNone(c_waf.alive)

        # 503 Cloudflare JS challenge -> waf_blocked (not dead)
        c_waf_503 = L0.classify_http_probe("GET", 503, cf_html, "text/html")
        self.assertEqual(c_waf_503.category, "waf_blocked")
        self.assertFalse(c_waf_503.is_dead)

        # 502 / 503 / 504 / 522 / timeout (0) -> down_or_gateway_error
        for code in (502, 503, 504, 522, 0):
            c_down = L0.classify_http_probe("GET", code, "Bad Gateway / Origin Timed Out", "text/html")
            self.assertEqual(c_down.category, "down_or_gateway_error", f"status={code}")
            self.assertFalse(c_down.alive)
            self.assertTrue(c_down.is_dead)

        # 301 / 302 login redirect -> login_redirect (alive gateway, requires login)
        c_301 = L0.classify_http_probe(
            "GET",
            301,
            "<html>Moved Permanently to /login</html>",
            "text/html",
            location="https://panel.example/login",
        )
        self.assertEqual(c_301.category, "login_redirect")
        self.assertTrue(c_301.alive)
        self.assertFalse(c_301.is_dead)
        self.assertTrue(c_301.requires_login)

        c_302 = L0.classify_http_probe("GET", 302, "", "", location="/auth/signin")
        self.assertEqual(c_302.category, "login_redirect")
        self.assertTrue(c_302.alive)

    def test_waf_blocked_get_never_marks_dead_or_sends_post(self):
        calls: list[str] = []

        def fake_requester(method, url, headers, payload, proxy, timeout_s):
            calls.append(method)
            return (403, "<html><title>Just a moment...</title>Cloudflare Ray ID: 123</html>", "text/html", "")

        res = L0.run_l0_cascade_probe(
            "cf-protected.example",
            requester=fake_requester,
            proxy_pool=["http://res1.proxy.local:8080"],
        )
        self.assertEqual(res.category, "waf_blocked")
        self.assertFalse(res.is_dead)
        self.assertFalse(res.post_attempted)
        self.assertNotIn("POST", calls)

    def test_six_hour_post_cooldown_ledger_persistence(self):
        with tempfile.TemporaryDirectory() as td:
            ledger_path = Path(td) / "l0-post-cooldown.json"
            t0 = 1_765_000_000.0

            ledger = L0.PostProbeCooldownLedger(ledger_path)
            self.assertEqual(ledger.cooldown_seconds, 21600.0)
            self.assertTrue(ledger.can_probe("alpha.example", now=t0))

            calls: list[tuple[str, str, str | None, str | None]] = []

            def inconclusive_get_then_post_401(method, url, headers, payload, proxy, timeout_s):
                calls.append((method, url, proxy, headers.get("Authorization")))
                if method == "GET":
                    return (404, "not found", "text/plain", "")
                return (
                    401,
                    '{"error":{"message":"Invalid token","type":"authentication_error"}}',
                    "application/json",
                    "",
                )

            # First probe executes POST and writes ledger
            r1 = L0.run_l0_cascade_probe(
                "alpha.example",
                requester=inconclusive_get_then_post_401,
                cooldown_ledger=ledger,
                proxy_pool="http://p1.res.local:8080,http://p2.res.local:8080",
                now=t0,
            )
            self.assertTrue(r1.post_attempted)
            self.assertEqual(r1.category, "alive_protocol")
            self.assertIsNotNone(r1.proxy_used)
            self.assertTrue(ledger_path.is_file())

            # Reload ledger from disk; 1 second before 6h expiry MUST still block POST
            reloaded = L0.PostProbeCooldownLedger(ledger_path)
            self.assertFalse(reloaded.can_probe("alpha.example", now=t0 + 21599.0))
            self.assertAlmostEqual(reloaded.remaining_seconds("alpha.example", now=t0 + 21599.0), 1.0, places=2)
            # Independent domain is not blocked
            self.assertTrue(reloaded.can_probe("beta.example", now=t0 + 100.0))

            calls.clear()
            r2 = L0.run_l0_cascade_probe(
                "alpha.example",
                requester=inconclusive_get_then_post_401,
                cooldown_ledger=reloaded,
                proxy_pool="http://p1.res.local:8080,http://p2.res.local:8080",
                now=t0 + 3600.0,
            )
            self.assertFalse(r2.post_attempted)
            self.assertEqual(r2.skip_reason, "cooldown_active")
            self.assertAlmostEqual(r2.cooldown_remaining_s, 18000.0, places=1)
            self.assertTrue(all(m == "GET" for m, _, _, _ in calls))

            # At exactly +6h (21,600s), POST is allowed again
            self.assertTrue(reloaded.can_probe("alpha.example", now=t0 + 21600.0))
            r3 = L0.run_l0_cascade_probe(
                "alpha.example",
                requester=inconclusive_get_then_post_401,
                cooldown_ledger=reloaded,
                proxy_pool="http://p1.res.local:8080",
                now=t0 + 21600.0,
            )
            self.assertTrue(r3.post_attempted)
            self.assertEqual(r3.category, "alive_protocol")

    def test_post_disabled_by_default_without_rotating_proxy_pool(self):
        calls: list[str] = []

        def fake_requester(method, url, headers, payload, proxy, timeout_s):
            calls.append(method)
            if method == "POST":
                raise AssertionError("POST must NOT be sent when rotating proxy pool is absent")
            return (404, "not found", "text/plain", "")

        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("L0_PROXY_POOL", None)
            sel = L0.pick_rotating_proxy(None, "noproxy.example")
            self.assertFalse(sel.allowed)
            self.assertIsNone(sel.proxy)
            self.assertEqual(sel.skip_reason, "no_rotating_proxy")

            res = L0.run_l0_cascade_probe(
                "noproxy.example",
                requester=fake_requester,
                proxy_pool=None,
            )
            self.assertFalse(res.post_attempted)
            self.assertEqual(res.skip_reason, "no_rotating_proxy")
            self.assertEqual(calls, ["GET", "GET", "GET"])

        # With L0_PROXY_POOL env var, proxy rotation selects a valid proxy
        with mock.patch.dict(
            os.environ,
            {"L0_PROXY_POOL": "http://u:p@res-a.local:9000, http://u:p@res-b.local:9000, http://u:p@res-c.local:9000"},
        ):
            chosen = {L0.pick_rotating_proxy(None, f"site-{i}.example").proxy for i in range(25)}
            self.assertGreaterEqual(len(chosen), 2)
            self.assertNotIn(None, chosen)

    def test_compliant_fake_key_format_randomness_ua_and_jitter(self):
        pattern = re.compile(r"^sk-[A-Za-z0-9]{48}$")
        keys = [L0.generate_compliant_fake_key() for _ in range(50)]
        self.assertEqual(len(set(keys)), 50)
        for key in keys:
            self.assertEqual(len(key), 51)
            self.assertRegex(key, pattern)
            self.assertNotIn("liveness", key.lower())
            self.assertNotIn("probe", key.lower())
            self.assertNotIn("sk-rp-", key.lower())

        uas = {L0.pick_realistic_ua() for _ in range(40)}
        self.assertGreaterEqual(len(uas), 4)
        for ua in uas:
            self.assertNotIn("python-urllib", ua.lower())
            self.assertNotIn("curl", ua.lower())

        rng = random.Random(42)
        jitters = [L0.compute_jitter_seconds(10.0, 120.0, rng=rng) for _ in range(30)]
        self.assertTrue(all(10.0 <= j <= 120.0 for j in jitters))
        self.assertGreater(len(set(jitters)), 10)


if __name__ == "__main__":
    unittest.main()
