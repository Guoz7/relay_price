"""Unit tests for L0 semantic classification & WAF short-circuit in tools/refresh.py."""
from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import refresh as R  # noqa: E402


CF_403_HTML = (
    b"<!DOCTYPE html><html><head><title>Just a moment...</title></head>"
    b"<body><div id='cf-browser-verification'>Checking your browser before accessing...</div>"
    b"<p>Cloudflare Ray ID: 89abcdef12345678</p></body></html>"
)

NORMAL_STATUS_JSON = json.dumps(
    {"success": True, "data": {"system_name": "DemoRelay", "version": "v0.10.2", "price": 7.0}}
).encode("utf-8")

NORMAL_PRICING_JSON = json.dumps(
    {
        "success": True,
        "data": [
            {
                "model_name": "claude-sonnet-5-5",
                "quota_type": 0,
                "model_ratio": 1.5,
                "completion_ratio": 5,
                "enable_groups": ["default"],
            }
        ],
        "group_ratio": {"default": 1},
    }
).encode("utf-8")


class RefreshL0ClassificationTests(unittest.TestCase):
    def test_cf_403_status_short_circuits_before_pricing(self):
        called_urls: list[str] = []

        def fake_get(url: str, ua: str, timeout: float, extra_headers=None):
            called_urls.append(url)
            if url.endswith("/api/status"):
                return 403, CF_403_HTML, "HTTP 403"
            raise AssertionError(f"Should have short-circuited before calling {url}")

        with mock.patch.object(R, "_get", side_effect=fake_get):
            res = R.fetch_one("cf-shield.example", "UA", 2.0)

        self.assertEqual(called_urls, ["https://cf-shield.example/api/status"])
        self.assertTrue(res["waf_blocked"])
        self.assertEqual(res["probe_status"], "waf_blocked")
        self.assertEqual(res["status_http"], 403)
        self.assertEqual(res["pricing_http"], 403)
        self.assertEqual(res["pricing_error"], "waf_blocked")
        self.assertIsNone(res["pricing"])
        # Preserve all legacy keys
        for key in (
            "domain",
            "fetched_at",
            "elapsed_ms",
            "status_sha256",
            "pricing_sha256",
            "status_http",
            "pricing_http",
            "status_error",
            "pricing_error",
            "status",
            "pricing",
            "system",
            "pricing_url",
        ):
            self.assertIn(key, res)

    def test_normal_200_status_and_pricing_is_alive(self):
        called_urls: list[str] = []

        def fake_get(url: str, ua: str, timeout: float, extra_headers=None):
            called_urls.append(url)
            if url.endswith("/api/status"):
                return 200, NORMAL_STATUS_JSON, None
            if url.endswith("/api/pricing"):
                return 200, NORMAL_PRICING_JSON, None
            return 404, b"", "HTTP 404"

        with mock.patch.object(R, "_get", side_effect=fake_get):
            res = R.fetch_one("healthy.example", "UA", 2.0)

        self.assertEqual(
            called_urls,
            ["https://healthy.example/api/status", "https://healthy.example/api/pricing"],
        )
        self.assertFalse(res["waf_blocked"])
        self.assertEqual(res["probe_status"], "alive")
        self.assertEqual(res["status_http"], 200)
        self.assertEqual(res["pricing_http"], 200)
        self.assertIsNotNone(res["pricing"])

    def test_network_timeout_is_timeout_and_not_waf(self):
        called_urls: list[str] = []

        def fake_get(url: str, ua: str, timeout: float, extra_headers=None):
            called_urls.append(url)
            return None, b"", "TimeoutError"

        with mock.patch.object(R, "_get", side_effect=fake_get):
            res = R.fetch_one("slow.example", "UA", 1.0)

        self.assertEqual(called_urls, ["https://slow.example/api/status"])
        self.assertFalse(res["waf_blocked"])
        self.assertEqual(res["probe_status"], "timeout")
        self.assertIsNone(res["status_http"])
        self.assertEqual(res["status_error"], "TimeoutError")
        self.assertEqual(res["pricing_error"], "TimeoutError")

    def test_verify_gateway_403_waf_or_closed_sets_waf_blocked(self):
        def fake_get(url: str, ua: str, timeout: float, extra_headers=None):
            return 403, CF_403_HTML, "HTTP 403"

        with mock.patch.object(R, "_get", side_effect=fake_get):
            gw = R.verify_gateway(
                "cf-closed.example",
                "UA",
                2.0,
                first_res={"pricing_http": 403, "status_http": 403, "waf_blocked": True},
            )

        self.assertIsNotNone(gw)
        assert gw is not None
        self.assertEqual(gw["system"], "waf-or-closed")
        self.assertEqual(gw["http_status"], 403)
        self.assertTrue(gw["waf_blocked"])
        self.assertEqual(gw["probe_status"], "waf_blocked")

    def test_verify_gateway_live_sub2api_sets_alive_and_not_waf(self):
        def fake_get(url: str, ua: str, timeout: float, extra_headers=None):
            if url.endswith("/api/v1/settings/public"):
                return 200, b'{"code":0,"data":{"site_name":"LiveSub","version":"0.3"}}', None
            return 404, b"", "HTTP 404"

        with mock.patch.object(R, "_get", side_effect=fake_get):
            gw = R.verify_gateway("sub2.example", "UA", 2.0, first_res={"pricing_http": 404})

        self.assertIsNotNone(gw)
        assert gw is not None
        self.assertEqual(gw["system"], "sub2api")
        self.assertFalse(gw["waf_blocked"])
        self.assertEqual(gw["probe_status"], "alive")

    def test_auth_bypass_still_attempts_pricing_even_if_status_waf(self):
        called_urls: list[str] = []

        def fake_get(url: str, ua: str, timeout: float, extra_headers=None):
            called_urls.append(url)
            if url.endswith("/api/status"):
                return 403, CF_403_HTML, "HTTP 403"
            if url.endswith("/api/pricing"):
                return 200, NORMAL_PRICING_JSON, None
            return 404, b"", "HTTP 404"

        with mock.patch.object(R, "_get", side_effect=fake_get):
            res = R.fetch_one(
                "authed.example",
                "UA",
                2.0,
                auth={"access_token": "tok-123"},
            )

        self.assertEqual(
            called_urls,
            ["https://authed.example/api/status", "https://authed.example/api/pricing"],
        )
        self.assertIsNotNone(res["pricing"])
        self.assertFalse(res["waf_blocked"])
        self.assertEqual(res["probe_status"], "alive")

    def test_auth_required_401_pricing_json(self):
        def fake_get(url: str, ua: str, timeout: float, extra_headers=None):
            if url.endswith("/api/status"):
                return 200, NORMAL_STATUS_JSON, None
            return 401, b'{"success":false,"message":"login required"}', "HTTP 401"

        with mock.patch.object(R, "_get", side_effect=fake_get):
            res = R.fetch_one("closed-price.example", "UA", 2.0)

        self.assertFalse(res["waf_blocked"])
        self.assertEqual(res["probe_status"], "auth_required")


if __name__ == "__main__":
    unittest.main()
