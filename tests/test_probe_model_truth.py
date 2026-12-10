"""Unit tests for Phase B1 4-Step Deterministic True-Key Verification Probe.

100% offline mocked HTTP transport — zero live network calls.
Run with:
  py -3.12 -m unittest discover -s tests -p "test_probe_model_truth.py" -v
"""

from __future__ import annotations

import contextlib
import io
import json
import shutil
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from unittest import mock
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import probe_model_truth as PMT  # noqa: E402


class RecordingMockTransport:
    """Deterministic in-memory mock transport implementing `PMT.HttpTransport`."""

    def __init__(
        self,
        json_handler: Callable[[str, str, dict[str, str], dict[str, Any] | None], PMT.HttpResponse] | None = None,
        stream_handler: Callable[[str, str, dict[str, str], dict[str, Any] | None, str], PMT.HttpResponse] | None = None,
    ) -> None:
        self.json_handler = json_handler
        self.stream_handler = stream_handler
        self.calls: list[dict[str, Any]] = []

    def request_json(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        payload: dict[str, Any] | None = None,
        timeout: float = 30.0,
    ) -> PMT.HttpResponse:
        self.calls.append(
            {
                "kind": "json",
                "method": method,
                "url": url,
                "headers": dict(headers),
                "payload": payload,
                "timeout": timeout,
            }
        )
        if self.json_handler is None:
            raise AssertionError(f"Unexpected JSON call: {method} {url}")
        return self.json_handler(method, url, headers, payload)

    def request_stream(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        payload: dict[str, Any] | None = None,
        timeout: float = 30.0,
        protocol: str = "openai",
    ) -> PMT.HttpResponse:
        self.calls.append(
            {
                "kind": "stream",
                "method": method,
                "url": url,
                "headers": dict(headers),
                "payload": payload,
                "timeout": timeout,
                "protocol": protocol,
            }
        )
        if self.stream_handler is None:
            raise AssertionError(f"Unexpected stream call: {method} {url}")
        return self.stream_handler(method, url, headers, payload, protocol)


class FailOnNetworkTransport:
    """Guard transport asserting that `--dry-run` performs ZERO network calls."""

    def request_json(self, *args: Any, **kwargs: Any) -> PMT.HttpResponse:
        raise AssertionError(f"Network JSON call forbidden in dry-run: {args}")

    def request_stream(self, *args: Any, **kwargs: Any) -> PMT.HttpResponse:
        raise AssertionError(f"Network stream call forbidden in dry-run: {args}")


def _make_target(**overrides: Any) -> PMT.ProbeTarget:
    defaults: dict[str, Any] = {
        "domain": "relay.example.com",
        "base_url": "https://relay.example.com/v1",
        "api_key": "sk-test-secret-alpha-987654321",
        "model_slug": "deepseek-v3.2",
        "raw_model": "deepseek-v3.2",
        "protocol": "openai",
        "group": "default",
        "claimed_input_per_m": 2.0,
        "claimed_output_per_m": 8.0,
        "claimed_topup_price": 1.0,
        "claimed_cache_discount": True,
        "quota_per_unit": 500_000.0,
    }
    defaults.update(overrides)
    return PMT.ProbeTarget(**defaults)


class Step1AliasRoutingTests(unittest.TestCase):
    def test_deepseek_v3_2_matches_vendor_prefixed_alias(self) -> None:
        target = _make_target(model_slug="deepseek-v3.2", raw_model="deepseek-v3.2")

        def on_json(method: str, url: str, headers: dict[str, str], payload: Any) -> PMT.HttpResponse:
            self.assertEqual(method, "GET")
            self.assertEqual(url, "https://relay.example.com/v1/models")
            self.assertEqual(headers["Authorization"], f"Bearer {target.api_key}")
            return PMT.HttpResponse(
                status_code=200,
                body_json={
                    "object": "list",
                    "data": [
                        {"id": "gpt-4o-mini"},
                        {"id": "deepseek-ai/DeepSeek-V3.2"},
                        {"id": "deepseek-ai/DeepSeek-V3.2-Exp"},
                    ],
                },
                total_ms=42.5,
            )

        res = PMT.step1_route_check(target, RecordingMockTransport(json_handler=on_json))
        self.assertTrue(res["models_endpoint_hit"])
        self.assertEqual(res["matched_model_id"], "deepseek-ai/DeepSeek-V3.2")
        self.assertEqual(res["match_type"], "alias")
        self.assertTrue(res["alias_mismatch"])
        self.assertEqual(res["available_model_count"], 3)
        self.assertIsNone(res["error"])

    def test_alias_matching_rejects_wrong_variant_and_handles_nested_prefix(self) -> None:
        hit, mid, mtype = PMT.match_model_in_catalog(
            "deepseek-v3.2",
            "deepseek-v3.2",
            ["deepseek-ai/DeepSeek-V3.2-Exp", "deepseek-v3.1", "deepseek-chat"],
        )
        self.assertFalse(hit)
        self.assertEqual(mid, "")
        self.assertEqual(mtype, "none")

        hit2, mid2, mtype2 = PMT.match_model_in_catalog(
            "deepseek-v3.2",
            "deepseek-v3.2",
            ["[官转] Pro/deepseek-ai/DeepSeek-V3.2"],
        )
        self.assertTrue(hit2)
        self.assertEqual(mid2, "[官转] Pro/deepseek-ai/DeepSeek-V3.2")
        self.assertEqual(mtype2, "alias")

        hit3, mid3, _ = PMT.match_model_in_catalog(
            "claude-sonnet-5-5",
            "claude-sonnet-5-5",
            ["anthropic/claude-sonnet-5.5"],
        )
        self.assertTrue(hit3)
        self.assertEqual(mid3, "anthropic/claude-sonnet-5.5")


class Step2PromptCacheTests(unittest.TestCase):
    def test_true_cache_hit_openai_shape_and_prefix_immutability(self) -> None:
        target = _make_target(model_slug="gpt-6.1-sol", raw_model="gpt-6.1-sol", protocol="openai", claimed_cache_discount=True)
        seen_payloads: list[dict[str, Any]] = []
        sleeps: list[float] = []

        def on_json(method: str, url: str, headers: dict[str, str], payload: Any) -> PMT.HttpResponse:
            seen_payloads.append(payload)
            if len(seen_payloads) == 1:
                return PMT.HttpResponse(
                    status_code=200,
                    body_json={
                        "choices": [{"message": {"content": "R-001"}}],
                        "usage": {
                            "prompt_tokens": 1560,
                            "completion_tokens": 6,
                            "prompt_tokens_details": {"cached_tokens": 0},
                        },
                    },
                    ttft_ms=1200.0,
                    total_ms=1200.0,
                )
            return PMT.HttpResponse(
                status_code=200,
                body_json={
                    "choices": [{"message": {"content": "R-002"}}],
                    "usage": {
                        "prompt_tokens": 1560,
                        "completion_tokens": 6,
                        "prompt_tokens_details": {"cached_tokens": 1408},
                    },
                },
                ttft_ms=300.0,
                total_ms=300.0,
            )

        res = PMT.step2_prompt_cache_probe(
            target,
            "gpt-6.1-sol",
            RecordingMockTransport(json_handler=on_json),
            probe_id="pid-openai-01",
            sleep_sec=2.0,
            sleep_fn=sleeps.append,
        )
        self.assertEqual(sleeps, [2.0])
        self.assertEqual(len(seen_payloads), 2)
        sys_r1 = seen_payloads[0]["messages"][0]["content"]
        sys_r2 = seen_payloads[1]["messages"][0]["content"]
        usr_r1 = seen_payloads[0]["messages"][1]["content"]
        usr_r2 = seen_payloads[1]["messages"][1]["content"]

        # Exact identical system prefix (~1,500 tokens), probe_id ONLY in user message
        self.assertEqual(sys_r1, sys_r2)
        self.assertGreaterEqual(PMT.estimate_tokens(sys_r1), 1300)
        self.assertLessEqual(PMT.estimate_tokens(sys_r1), 2200)
        self.assertNotIn("pid-openai-01", sys_r1)
        self.assertIn("pid-openai-01", usr_r1)
        self.assertIn("pid-openai-01", usr_r2)
        self.assertNotEqual(usr_r1, usr_r2)
        self.assertEqual(seen_payloads[0]["max_tokens"], 16)
        self.assertIs(seen_payloads[0]["stream"], False)

        self.assertTrue(res["ok"])
        self.assertTrue(res["cache_hit"])
        self.assertEqual(res["cached_tokens_r2"], 1408)
        self.assertEqual(res["cache_field_source"], "openai_prompt_tokens_details")
        self.assertEqual(res["cache_hit_rate"], round(1408 / 1560, 4))
        self.assertFalse(res["is_fake_cache"])
        self.assertEqual(res["ttft_speedup_ratio"], 4.0)

    def test_true_cache_hit_deepseek_shape(self) -> None:
        target = _make_target(model_slug="deepseek-v3.2", raw_model="deepseek-v3.2", protocol="openai", claimed_cache_discount=True)
        call_n = 0

        def on_json(method: str, url: str, headers: dict[str, str], payload: Any) -> PMT.HttpResponse:
            nonlocal call_n
            call_n += 1
            if call_n == 1:
                return PMT.HttpResponse(
                    status_code=200,
                    body_json={
                        "usage": {
                            "prompt_tokens": 1540,
                            "completion_tokens": 5,
                            "prompt_cache_hit_tokens": 0,
                            "prompt_cache_miss_tokens": 1540,
                        }
                    },
                    ttft_ms=900.0,
                    total_ms=900.0,
                )
            return PMT.HttpResponse(
                status_code=200,
                body_json={
                    "usage": {
                        "prompt_tokens": 1540,
                        "completion_tokens": 5,
                        "prompt_cache_hit_tokens": 1472,
                        "prompt_cache_miss_tokens": 68,
                    }
                },
                ttft_ms=300.0,
                total_ms=300.0,
            )

        res = PMT.step2_prompt_cache_probe(
            target,
            "deepseek-ai/DeepSeek-V3.2",
            RecordingMockTransport(json_handler=on_json),
            probe_id="pid-ds-02",
            sleep_sec=0.0,
        )
        self.assertTrue(res["cache_hit"])
        self.assertEqual(res["cached_tokens_r2"], 1472)
        self.assertEqual(res["cache_field_source"], "deepseek_prompt_cache_hit_tokens")
        self.assertEqual(res["cache_hit_rate"], round(1472 / 1540, 4))
        self.assertFalse(res["is_fake_cache"])
        self.assertEqual(res["ttft_speedup_ratio"], 3.0)

    def test_true_cache_hit_anthropic_shape(self) -> None:
        target = _make_target(
            model_slug="claude-sonnet-5-5",
            raw_model="claude-sonnet-5-5",
            protocol="anthropic",
            claimed_cache_discount=True,
        )
        seen_urls: list[str] = []
        seen_headers: list[dict[str, str]] = []
        seen_payloads: list[dict[str, Any]] = []

        def on_json(method: str, url: str, headers: dict[str, str], payload: Any) -> PMT.HttpResponse:
            seen_urls.append(url)
            seen_headers.append(headers)
            seen_payloads.append(payload)
            if len(seen_payloads) == 1:
                return PMT.HttpResponse(
                    status_code=200,
                    body_json={
                        "content": [{"type": "text", "text": "R-001"}],
                        "usage": {
                            "input_tokens": 35,
                            "cache_creation_input_tokens": 1500,
                            "cache_read_input_tokens": 0,
                            "output_tokens": 8,
                        },
                    },
                    ttft_ms=1500.0,
                    total_ms=1500.0,
                )
            return PMT.HttpResponse(
                status_code=200,
                body_json={
                    "content": [{"type": "text", "text": "R-002"}],
                    "usage": {
                        "input_tokens": 35,
                        "cache_creation_input_tokens": 0,
                        "cache_read_input_tokens": 1500,
                        "output_tokens": 8,
                    },
                },
                ttft_ms=500.0,
                total_ms=500.0,
            )

        res = PMT.step2_prompt_cache_probe(
            target,
            "claude-sonnet-5-5",
            RecordingMockTransport(json_handler=on_json),
            probe_id="pid-anth-03",
            sleep_sec=0.0,
        )
        self.assertTrue(all(u.endswith("/v1/messages") for u in seen_urls))
        self.assertEqual(seen_headers[0]["x-api-key"], target.api_key)
        self.assertEqual(seen_payloads[0]["system"][0]["cache_control"], {"type": "ephemeral"})
        self.assertEqual(seen_payloads[0]["system"][0]["text"], seen_payloads[1]["system"][0]["text"])
        self.assertTrue(res["cache_hit"])
        self.assertEqual(res["prompt_tokens_r2"], 1535)
        self.assertEqual(res["cached_tokens_r2"], 1500)
        self.assertEqual(res["cache_field_source"], "anthropic_cache_read_input_tokens")
        self.assertEqual(res["cache_hit_rate"], round(1500 / 1535, 4))
        self.assertFalse(res["is_fake_cache"])
        self.assertEqual(res["ttft_speedup_ratio"], 3.0)

    def test_fake_cache_detection_and_threshold_boundary(self) -> None:
        target = _make_target(claimed_cache_discount=True)

        def on_zero_cache(method: str, url: str, headers: dict[str, str], payload: Any) -> PMT.HttpResponse:
            return PMT.HttpResponse(
                status_code=200,
                body_json={
                    "usage": {
                        "prompt_tokens": 1520,
                        "completion_tokens": 8,
                        "prompt_tokens_details": {"cached_tokens": 0},
                    }
                },
                ttft_ms=700.0,
                total_ms=700.0,
            )

        res = PMT.step2_prompt_cache_probe(
            target,
            "deepseek-v3.2",
            RecordingMockTransport(json_handler=on_zero_cache),
            probe_id="pid-fake-01",
            sleep_sec=0.0,
        )
        self.assertTrue(res["ok"])
        self.assertFalse(res["cache_hit"])
        self.assertEqual(res["cache_hit_rate"], 0.0)
        self.assertTrue(res["is_fake_cache"])

        # Below 100-token threshold (99 -> miss -> fake cache)
        def on_99_cache(method: str, url: str, headers: dict[str, str], payload: Any) -> PMT.HttpResponse:
            return PMT.HttpResponse(
                status_code=200,
                body_json={"usage": {"prompt_tokens": 1500, "completion_tokens": 5, "prompt_cache_hit_tokens": 99}},
                ttft_ms=500.0,
                total_ms=500.0,
            )

        res99 = PMT.step2_prompt_cache_probe(
            target,
            "deepseek-v3.2",
            RecordingMockTransport(json_handler=on_99_cache),
            probe_id="pid-99",
            sleep_sec=0.0,
        )
        self.assertFalse(res99["cache_hit"])
        self.assertTrue(res99["is_fake_cache"])

        # When station did NOT claim cache discount, cached_tokens=0 is NOT flagged as fake cache
        unclaimed = _make_target(claimed_cache_discount=False)
        res_unclaimed = PMT.step2_prompt_cache_probe(
            unclaimed,
            "deepseek-v3.2",
            RecordingMockTransport(json_handler=on_zero_cache),
            probe_id="pid-no-claim",
            sleep_sec=0.0,
        )
        self.assertFalse(res_unclaimed["cache_hit"])
        self.assertFalse(res_unclaimed["is_fake_cache"])


class Step3BalanceDiffTests(unittest.TestCase):
    def _balance_transport(
        self,
        quota_before: float,
        quota_after: float,
        prompt_tokens: int,
        completion_tokens: int,
        balance_status: int = 200,
    ) -> RecordingMockTransport:
        bal_calls = 0

        def on_json(method: str, url: str, headers: dict[str, str], payload: Any) -> PMT.HttpResponse:
            nonlocal bal_calls
            if url.endswith("/api/user/self"):
                bal_calls += 1
                if balance_status != 200:
                    return PMT.HttpResponse(status_code=balance_status, error=f"HTTP {balance_status}: unauthorized")
                q = quota_before if bal_calls == 1 else quota_after
                return PMT.HttpResponse(status_code=200, body_json={"success": True, "data": {"quota": q}})
            return PMT.HttpResponse(
                status_code=200,
                body_json={"usage": {"prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens}},
            )

        return RecordingMockTransport(json_handler=on_json)

    def test_balance_diff_match_1to1_rmb_and_usd_quota(self) -> None:
        # 1:1 RMB station: 1000 in @ ¥2/M + 100 out @ ¥8/M = ¥0.0028 -> 1400 quota (@ 500_000/unit)
        # Deduct 1435 quota (+2.5%, within <= 5% tolerance -> MATCH)
        target_rmb = _make_target(
            claimed_input_per_m=2.0,
            claimed_output_per_m=8.0,
            claimed_topup_price=1.0,
            quota_per_unit=500_000.0,
        )
        tx1 = self._balance_transport(50_000_000, 49_998_565, prompt_tokens=1000, completion_tokens=100)
        res1 = PMT.step3_balance_diff_probe(target_rmb, "deepseek-v3.2", tx1, probe_id="bal-rmb")
        self.assertEqual(res1["rate_verdict"], "MATCH")
        self.assertEqual(res1["actual_deducted_quota"], 1435)
        self.assertAlmostEqual(res1["actual_quota_cost_units"], 1435 / 500_000.0, places=8)
        self.assertAlmostEqual(res1["deviation_pct"], 2.5, places=2)

        # USD quota station: topup ¥7.0/$1, listed ¥1.995/M in ($0.285), ¥7.98/M out ($1.14)
        # 1000 in + 100 out -> $0.000399 -> 199.5 quota -> ¥0.002793 exact MATCH
        target_usd = _make_target(
            claimed_input_per_m=1.995,
            claimed_output_per_m=7.98,
            claimed_topup_price=7.0,
            quota_per_unit=500_000.0,
        )
        tx2 = self._balance_transport(10_000_000, 9_999_800.5, prompt_tokens=1000, completion_tokens=100)
        res2 = PMT.step3_balance_diff_probe(target_usd, "deepseek-v3.2", tx2, probe_id="bal-usd")
        self.assertEqual(res2["rate_verdict"], "MATCH")
        self.assertAlmostEqual(res2["deviation_pct"], 0.0, places=2)
        self.assertAlmostEqual(res2["implied_topup_price"], 7.0, places=2)

    def test_balance_diff_detects_hidden_multiplier_and_wrong_73_default(self) -> None:
        # Hidden 2x multiplier: expected ¥0.0028 (1400 quota), actually deducted 2800 quota -> +100% DEVIATION
        target_hidden = _make_target(
            claimed_input_per_m=2.0,
            claimed_output_per_m=8.0,
            claimed_topup_price=1.0,
            quota_per_unit=500_000.0,
        )
        tx_hidden = self._balance_transport(50_000_000, 49_997_200, prompt_tokens=1000, completion_tokens=100)
        res_hidden = PMT.step3_balance_diff_probe(target_hidden, "deepseek-v3.2", tx_hidden, probe_id="bal-2x")
        self.assertEqual(res_hidden["rate_verdict"], "DEVIATION")
        self.assertAlmostEqual(res_hidden["deviation_pct"], 100.0, places=2)
        self.assertAlmostEqual(res_hidden["effective_multiplier"], 2.0, places=2)

        # Wrong New API factory default 7.3 on a 1:1 RMB station:
        # Station deducts 1400 quota (0.0028 RMB units), config claims topup 7.3 -> actual_cny = 0.02044 vs expected 0.0028 -> +630% DEVIATION
        target_73 = _make_target(
            claimed_input_per_m=2.0,
            claimed_output_per_m=8.0,
            claimed_topup_price=7.3,
            quota_per_unit=500_000.0,
        )
        tx_73 = self._balance_transport(50_000_000, 49_998_600, prompt_tokens=1000, completion_tokens=100)
        res_73 = PMT.step3_balance_diff_probe(target_73, "deepseek-v3.2", tx_73, probe_id="bal-73")
        self.assertEqual(res_73["rate_verdict"], "DEVIATION")
        self.assertAlmostEqual(res_73["deviation_pct"], 630.0, places=2)
        self.assertAlmostEqual(res_73["implied_topup_price"], 1.0, places=3)

    def test_balance_diff_unavailable_on_401_and_404(self) -> None:
        target = _make_target()
        for code in (401, 404):
            tx = self._balance_transport(0, 0, prompt_tokens=100, completion_tokens=10, balance_status=code)
            res = PMT.step3_balance_diff_probe(target, "deepseek-v3.2", tx, probe_id=f"bal-{code}")
            self.assertEqual(res["rate_verdict"], "UNAVAILABLE")
            self.assertEqual(res["balance_endpoint_status_before"], code)
            self.assertIsNone(res["completion_http_status"])
            self.assertEqual(len(tx.calls), 1)  # Stopped early, did not waste a completion call


class Step4LatencyAndSseTests(unittest.TestCase):
    def test_p50_p95_tps_median_and_unique_nonces(self) -> None:
        target = _make_target()
        # 5 samples with exact TTFTs [100, 200, 300, 400, 1000]:
        # P50 = 300.0, P95 = 400 + 0.8 * (1000 - 400) = 880.0
        # Output tokens = 21 each, decode duration = (total_ms - ttft_ms) = [500, 400, 500, 1000, 250] ms
        # TPS = 20 / decode_sec = [40.0, 50.0, 40.0, 20.0, 80.0] -> median = 40.0
        specs = [
            (100.0, 600.0, 21),
            (200.0, 600.0, 21),
            (300.0, 800.0, 21),
            (400.0, 1400.0, 21),
            (1000.0, 1250.0, 21),
        ]
        idx = 0
        seen_prompts: list[str] = []

        def on_stream(method: str, url: str, headers: dict[str, str], payload: Any, protocol: str) -> PMT.HttpResponse:
            nonlocal idx
            seen_prompts.append(payload["messages"][-1]["content"])
            ttft, total, out_tok = specs[idx]
            idx += 1
            return PMT.HttpResponse(
                status_code=200,
                ttft_ms=ttft,
                total_ms=total,
                stream_chunks=out_tok,
                stream_text_len=out_tok * 4,
                usage={"prompt_tokens": 40, "completion_tokens": out_tok},
            )

        res = PMT.step4_latency_probe(
            target,
            "deepseek-v3.2",
            RecordingMockTransport(stream_handler=on_stream),
            probe_id="lat-01",
            samples=5,
        )
        self.assertEqual(len(set(seen_prompts)), 5)  # Every sample uses a distinct nonce
        self.assertEqual(res["ttft_p50_ms"], 300.0)
        self.assertEqual(res["ttft_p95_ms"], 880.0)
        self.assertEqual(res["tps_median"], 40.0)
        self.assertEqual(res["rate_429"], 0.0)
        self.assertEqual(res["success_rate"], 1.0)

    def test_429_rate_and_partial_failure_math(self) -> None:
        target = _make_target()
        responses = [
            PMT.HttpResponse(status_code=200, ttft_ms=200.0, total_ms=700.0, stream_chunks=11, stream_text_len=40, usage={"completion_tokens": 11}),
            PMT.HttpResponse(status_code=429, total_ms=50.0, error="HTTP 429: rate limit"),
            PMT.HttpResponse(status_code=200, ttft_ms=400.0, total_ms=900.0, stream_chunks=11, stream_text_len=40, usage={"completion_tokens": 11}),
            PMT.HttpResponse(status_code=429, total_ms=45.0, error="HTTP 429: too many requests"),
            PMT.HttpResponse(status_code=200, ttft_ms=600.0, total_ms=1100.0, stream_chunks=11, stream_text_len=40, usage={"completion_tokens": 11}),
        ]
        i = 0

        def on_stream(method: str, url: str, headers: dict[str, str], payload: Any, protocol: str) -> PMT.HttpResponse:
            nonlocal i
            r = responses[i]
            i += 1
            return r

        res = PMT.step4_latency_probe(
            target,
            "deepseek-v3.2",
            RecordingMockTransport(stream_handler=on_stream),
            probe_id="lat-429",
            samples=5,
        )
        self.assertEqual(res["count_429"], 2)
        self.assertEqual(res["rate_429"], 0.4)
        self.assertEqual(res["success_count"], 3)
        self.assertEqual(res["success_rate"], 0.6)
        # Successful TTFTs = [200, 400, 600] -> P50 = 400.0, P95 = 400 + 0.9 * 200 = 580.0
        self.assertEqual(res["ttft_p50_ms"], 400.0)
        self.assertEqual(res["ttft_p95_ms"], 580.0)
        self.assertEqual(res["tps_median"], 20.0)

    def test_sse_line_parser_openai_and_anthropic(self) -> None:
        ticks = iter([1.25, 1.30])
        oa_lines = [
            'data: {"choices":[{"delta":{"role":"assistant"}}]}\n',
            'data: {"choices":[{"delta":{"content":"Hello"}}]}\n',
            'data: {"choices":[{"delta":{"content":" world"}}]}\n',
            'data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":2}}\n',
            "data: [DONE]\n",
        ]
        ttft, chunks, text_len, usage = PMT.parse_sse_lines(oa_lines, t0=1.0, protocol="openai", clock=lambda: next(ticks))
        self.assertAlmostEqual(ttft or 0.0, 250.0, places=2)
        self.assertEqual(chunks, 2)
        self.assertEqual(text_len, len("Hello world"))
        self.assertEqual(usage["completion_tokens"], 2)

        ticks_a = iter([2.4])
        anth_lines = [
            'event: message_start\n',
            'data: {"type":"message_start","message":{"usage":{"input_tokens":15,"cache_read_input_tokens":120}}}\n',
            'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"OK"}}\n',
            'data: {"type":"message_delta","usage":{"output_tokens":5}}\n',
        ]
        ttft_a, chunks_a, text_len_a, usage_a = PMT.parse_sse_lines(
            anth_lines, t0=2.0, protocol="anthropic", clock=lambda: next(ticks_a)
        )
        self.assertAlmostEqual(ttft_a or 0.0, 400.0, places=2)
        self.assertEqual(chunks_a, 1)
        self.assertEqual(text_len_a, 2)
        self.assertEqual(usage_a["output_tokens"], 5)
        self.assertEqual(usage_a["cache_read_input_tokens"], 120)


class RedactionCliAndEndToEndTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="rp_truth_test_"))

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_full_cli_run_receipt_schema_and_strict_secret_redaction(self) -> None:
        secret_key = "sk-live-ULTRASECRETKEY999888777"
        secret_bal = "bal_secret_session_tok_555444333"
        cfg_path = self.tmp / "targets.json"
        out_path = self.tmp / "out" / "model-truth-receipts.json"
        cfg_path.write_text(
            json.dumps(
                {
                    "targets": [
                        {
                            "domain": "clean.relay.test",
                            "base_url": "https://clean.relay.test/v1",
                            "api_key": secret_key,
                            "balance_token": secret_bal,
                            "balance_user_id": "42",
                            "claimed_topup_price": 1.0,
                            "quota_per_unit": 500000,
                            "routes": [
                                {
                                    "model_slug": "deepseek-v3.2",
                                    "raw_model": "deepseek-v3.2",
                                    "protocol": "openai",
                                    "claimed_input_per_m": 2.0,
                                    "claimed_output_per_m": 8.0,
                                    "claimed_cache_discount": True,
                                }
                            ],
                        },
                        {
                            "domain": "leaky.relay.test",
                            "base_url": "https://leaky.relay.test",
                            "api_key": secret_key,
                            "balance_token": secret_bal,
                            "model_slug": "deepseek-v3.2",
                            "raw_model": "deepseek-v3.2",
                            "claimed_topup_price": 1.0,
                            "claimed_input_per_m": 2.0,
                            "claimed_output_per_m": 8.0,
                            "claimed_cache_discount": True,
                        },
                    ]
                }
            ),
            encoding="utf-8",
        )

        clean_bal_n = 0
        clean_chat_n = 0

        def on_json(method: str, url: str, headers: dict[str, str], payload: Any) -> PMT.HttpResponse:
            nonlocal clean_bal_n, clean_chat_n
            if "leaky.relay.test" in url:
                # Deliberately echo BOTH secrets inside upstream error body to prove strict redaction!
                return PMT.HttpResponse(
                    status_code=401,
                    error=f"Invalid key {secret_key} / Bearer {secret_bal} rejected by gateway",
                )
            if url.endswith("/v1/models"):
                return PMT.HttpResponse(
                    status_code=200,
                    body_json={"data": [{"id": "deepseek-ai/DeepSeek-V3.2"}]},
                    total_ms=30.0,
                )
            if url.endswith("/api/user/self"):
                self.assertEqual(headers.get("New-Api-User"), "42")
                self.assertEqual(headers.get("Authorization"), f"Bearer {secret_bal}")
                clean_bal_n += 1
                return PMT.HttpResponse(
                    status_code=200,
                    body_json={"success": True, "data": {"quota": 50_000_000 if clean_bal_n == 1 else 49_998_600}},
                )
            # Step 2 (2 rounds) + Step 3 (1 completion): verify alias model ID is used!
            self.assertEqual(payload["model"], "deepseek-ai/DeepSeek-V3.2")
            clean_chat_n += 1
            if clean_chat_n == 1:
                return PMT.HttpResponse(
                    status_code=200,
                    body_json={"usage": {"prompt_tokens": 1520, "completion_tokens": 6, "prompt_cache_hit_tokens": 0}},
                    ttft_ms=800.0,
                    total_ms=800.0,
                )
            if clean_chat_n == 2:
                return PMT.HttpResponse(
                    status_code=200,
                    body_json={"usage": {"prompt_tokens": 1520, "completion_tokens": 6, "prompt_cache_hit_tokens": 1440}},
                    ttft_ms=200.0,
                    total_ms=200.0,
                )
            return PMT.HttpResponse(
                status_code=200,
                body_json={"usage": {"prompt_tokens": 1000, "completion_tokens": 100}},
                ttft_ms=250.0,
                total_ms=250.0,
            )

        def on_stream(method: str, url: str, headers: dict[str, str], payload: Any, protocol: str) -> PMT.HttpResponse:
            if "leaky.relay.test" in url:
                return PMT.HttpResponse(
                    status_code=401,
                    error=f"Denied Authorization: Bearer {secret_key}",
                )
            self.assertEqual(payload["model"], "deepseek-ai/DeepSeek-V3.2")
            return PMT.HttpResponse(
                status_code=200,
                ttft_ms=250.0,
                total_ms=750.0,
                stream_chunks=21,
                stream_text_len=84,
                usage={"prompt_tokens": 40, "completion_tokens": 21},
            )

        tx = RecordingMockTransport(json_handler=on_json, stream_handler=on_stream)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = PMT.main(
                [
                    "--config",
                    str(cfg_path),
                    "--model",
                    "deepseek-v3.2",
                    "--samples",
                    "3",
                    "--sleep-sec",
                    "0",
                    "--concurrency",
                    "2",
                    "--out",
                    str(out_path),
                ],
                transport=tx,
            )
        self.assertEqual(rc, 0)
        self.assertTrue(out_path.exists())

        raw_written = out_path.read_text(encoding="utf-8")
        # Strict zero-leak assertion across BOTH file output and stdout
        for forbidden in (secret_key, secret_bal, "ULTRASECRETKEY", "555444333"):
            self.assertNotIn(forbidden, raw_written)
            self.assertNotIn(forbidden, buf.getvalue())

        doc = json.loads(raw_written)
        self.assertEqual(doc["schema"], 1)
        self.assertIn("generated_at", doc)
        self.assertIn("clean.relay.test", doc["receipts"])
        self.assertIn("leaky.relay.test", doc["receipts"])

        clean = doc["receipts"]["clean.relay.test"]["deepseek-v3.2"]
        self.assertEqual(clean["ttl_hours"], 48)
        self.assertEqual(clean["gate2_grade"], "L-A")
        self.assertEqual(clean["gate3_grade"], "L-A")
        self.assertEqual(clean["gate5_grade"], "L-A")
        self.assertTrue(clean["models_endpoint_hit"])
        self.assertEqual(clean["matched_model_id"], "deepseek-ai/DeepSeek-V3.2")
        self.assertTrue(clean["cache_hit"])
        self.assertFalse(clean["is_fake_cache"])
        self.assertEqual(clean["rate_verdict"], "MATCH")
        self.assertEqual(clean["ttft_p50_ms"], 250.0)
        self.assertEqual(clean["tps_median"], 40.0)
        self.assertEqual(clean["rate_429"], 0.0)
        self.assertEqual(clean["success_rate"], 1.0)

        leaky = doc["receipts"]["leaky.relay.test"]["deepseek-v3.2"]
        self.assertIn("[REDACTED]", leaky["step1_route"]["error"])
        self.assertEqual(leaky["rate_verdict"], "UNAVAILABLE")
        self.assertEqual(leaky["gate3_grade"], "L-D")

    def test_dry_run_cli_makes_zero_network_calls_and_redacts_keys(self) -> None:
        secret_key = "sk-dryrun-DO-NOT-PRINT-1234567890"
        cfg_path = self.tmp / "dry.json"
        out_path = self.tmp / "should-not-exist.json"
        cfg_path.write_text(
            json.dumps(
                {
                    "targets": [
                        {
                            "domain": "demo.example.org",
                            "base_url": "https://demo.example.org/v1",
                            "api_key": "${TEST_PROBE_KEY}",
                            "topup_cny": 1.0,
                            "routes": [
                                {"canonical": "deepseek-v3.2", "model": "deepseek-v3.2", "listed_in_cny": 2.0, "listed_out_cny": 8.0},
                                {"canonical": "claude-sonnet-5-5", "model": "claude-sonnet-5-5", "listed_in_cny": 10.0, "listed_out_cny": 50.0},
                            ],
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )

        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = PMT.main(
                ["--config", str(cfg_path), "--model", "deepseek-v3.2", "--dry-run", "--samples", "5", "--out", str(out_path)],
                transport=FailOnNetworkTransport(),
                environ={"TEST_PROBE_KEY": secret_key},
            )
        self.assertEqual(rc, 0)
        self.assertFalse(out_path.exists())
        stdout_text = buf.getvalue()
        self.assertNotIn(secret_key, stdout_text)
        self.assertNotIn("DO-NOT-PRINT", stdout_text)

        plan = json.loads(stdout_text)
        self.assertTrue(plan["dry_run"])
        self.assertEqual(plan["target_count"], 1)
        self.assertEqual(plan["plan"][0]["model_slug"], "deepseek-v3.2")
        self.assertTrue(plan["plan"][0]["api_key_configured"])
        self.assertEqual(plan["plan"][0]["est_http_calls"], 11)

    def test_env_var_config_and_invalid_config_rejection(self) -> None:
        # Valid single-target env var config in dry-run
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = PMT.main(
                ["--dry-run"],
                transport=FailOnNetworkTransport(),
                environ={
                    "PROBE_BASE_URL": "https://env-station.example/v1",
                    "PROBE_API_KEY": "sk-env-secret-abcdef123456",
                    "PROBE_MODEL": "deepseek-v3.2",
                    "PROBE_TOPUP_PRICE": "1.0",
                },
            )
        self.assertEqual(rc, 0)
        self.assertNotIn("sk-env-secret-abcdef123456", buf.getvalue())
        parsed = json.loads(buf.getvalue())
        self.assertEqual(parsed["plan"][0]["domain"], "env-station.example")

        # Invalid URL in config -> exit code 2
        bad_cfg = self.tmp / "bad.json"
        bad_cfg.write_text(
            json.dumps({"targets": [{"domain": "x.test", "base_url": "ftp://invalid.test", "api_key": "sk-12345678", "model": "deepseek-v3.2"}]}),
            encoding="utf-8",
        )
        err_buf = io.StringIO()
        with contextlib.redirect_stderr(err_buf):
            rc_bad = PMT.main(["--config", str(bad_cfg), "--dry-run"], transport=FailOnNetworkTransport())
        self.assertEqual(rc_bad, 2)
        self.assertIn("Invalid URL", err_buf.getvalue())


class _FakeUrlopenResp:
    def __init__(self, status: int, body: bytes, content_type: str = "application/json") -> None:
        self.status = status
        self._body = body
        self.headers = {"Content-Type": content_type}

    def read(self) -> bytes:
        return self._body

    def __iter__(self):
        return iter(self._body.splitlines(keepends=True))

    def __enter__(self) -> "_FakeUrlopenResp":
        return self

    def __exit__(self, *args: Any) -> None:
        return None


class UrllibTransportAndBoundaryTests(unittest.TestCase):
    def test_urllib_transport_json_stream_and_http_error(self) -> None:
        tx = PMT.UrllibTransport()

        # 1. JSON 200
        with mock.patch.object(
            urllib.request,
            "urlopen",
            return_value=_FakeUrlopenResp(200, b'{"data":[{"id":"deepseek-v3.2"}]}'),
        ):
            r = tx.request_json("GET", "https://mock.test/v1/models", {"Authorization": "Bearer sk-x"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.body_json["data"][0]["id"], "deepseek-v3.2")

        # 2. HTTP 404 error
        err = urllib.error.HTTPError(
            "https://mock.test/api/user/self",
            404,
            "Not Found",
            hdrs=None,  # type: ignore[arg-type]
            fp=io.BytesIO(b'{"error":"not found"}'),
        )
        with mock.patch.object(urllib.request, "urlopen", side_effect=err):
            r404 = tx.request_json("GET", "https://mock.test/api/user/self", {})
        self.assertEqual(r404.status_code, 404)
        self.assertIn("404", r404.error or "")

        # 3. SSE stream via UrllibTransport
        sse_bytes = (
            b'data: {"choices":[{"delta":{"content":"hello"}}]}\n'
            b'data: {"choices":[{"delta":{"content":" world"}}]}\n'
            b'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":4}}\n'
            b"data: [DONE]\n"
        )
        with mock.patch.object(
            urllib.request,
            "urlopen",
            return_value=_FakeUrlopenResp(200, sse_bytes, content_type="text/event-stream"),
        ):
            rs = tx.request_stream("POST", "https://mock.test/v1/chat/completions", {}, payload={"stream": True})
        self.assertEqual(rs.status_code, 200)
        self.assertEqual(rs.stream_chunks, 2)
        self.assertIsNotNone(rs.ttft_ms)
        self.assertEqual((rs.usage or {}).get("completion_tokens"), 4)

    def test_usage_cache_max_precedence_and_5pct_boundary(self) -> None:
        # Max across all three provider fields
        u = PMT.extract_usage_metrics(
            {
                "prompt_tokens": 1600,
                "completion_tokens": 10,
                "prompt_tokens_details": {"cached_tokens": 200},
                "prompt_cache_hit_tokens": 1350,
                "cache_read_input_tokens": 900,
            }
        )
        self.assertEqual(u["cached_tokens"], 1350)
        self.assertEqual(u["cache_field_source"], "deepseek_prompt_cache_hit_tokens")

        # Exact 5.0% -> MATCH vs 5.5% -> DEVIATION
        t_ok = _make_target(claimed_input_per_m=2.0, claimed_output_per_m=8.0, claimed_topup_price=1.05)
        bal = [50_000_000, 49_998_600]  # 1400 quota -> 0.0028 units * 1.05 = 0.00294 vs 0.0028 (+5.0%)

        def _make_tx(q_list: list[float]) -> RecordingMockTransport:
            idx = 0

            def _h(m: str, url: str, h: dict[str, str], p: Any) -> PMT.HttpResponse:
                nonlocal idx
                if url.endswith("/api/user/self"):
                    q = q_list[idx]
                    idx += 1
                    return PMT.HttpResponse(status_code=200, body_json={"data": {"quota": q}})
                return PMT.HttpResponse(status_code=200, body_json={"usage": {"prompt_tokens": 1000, "completion_tokens": 100}})

            return RecordingMockTransport(json_handler=_h)

        r_match = PMT.step3_balance_diff_probe(t_ok, "deepseek-v3.2", _make_tx(bal), probe_id="b-5pct")
        self.assertEqual(r_match["deviation_pct"], 5.0)
        self.assertEqual(r_match["rate_verdict"], "MATCH")

        t_dev = _make_target(claimed_input_per_m=2.0, claimed_output_per_m=8.0, claimed_topup_price=1.055)
        r_dev = PMT.step3_balance_diff_probe(t_dev, "deepseek-v3.2", _make_tx(bal), probe_id="b-55pct")
        self.assertEqual(r_dev["deviation_pct"], 5.5)
        self.assertEqual(r_dev["rate_verdict"], "DEVIATION")


if __name__ == "__main__":
    unittest.main()
