"""Offline unit tests for tools/probe_l3_capabilities.py.

100% offline mocked HTTP transport & temp SQLite DB — zero live network calls.
Run with:
  py -3.12 -m unittest tests.test_probe_l3_capabilities -v
"""
from __future__ import annotations

from datetime import datetime, timezone
import gzip
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402
import probe_l3_capabilities as CAP  # noqa: E402


FIXED_NOW = lambda: datetime(2026, 12, 20, 20, 0, 0, tzinfo=timezone.utc)


class ScriptedMockTransport:
    """Thread-safe in-memory mock transport returning scripted TransportResult objects."""

    def __init__(
        self,
        responses: list[CAP.TransportResult],
        get_responses: dict[str, list[tuple[int, dict[str, Any] | None, str]]] | None = None,
    ) -> None:
        self._responses = list(responses)
        self._get_responses = {k: list(v) for k, v in (get_responses or {}).items()}
        self._lock = threading.Lock()
        self.calls: list[dict[str, Any]] = []
        self.get_calls: list[dict[str, Any]] = []

    def post_chat(
        self,
        url: str,
        api_key: str,
        payload: dict[str, Any],
        timeout: float,
        stream: bool,
    ) -> CAP.TransportResult:
        # Enforce the same hard max_tokens invariant as UrllibTransport
        max_toks = payload.get("max_tokens")
        assert isinstance(max_toks, int) and 1 <= max_toks <= CAP.HARD_MAX_TOKENS_CAP
        with self._lock:
            self.calls.append(
                {
                    "url": url,
                    "api_key": api_key,
                    "payload": payload,
                    "timeout": timeout,
                    "stream": stream,
                }
            )
            if not self._responses:
                raise AssertionError(f"Unexpected extra call #{len(self.calls)} to {url}")
            return self._responses.pop(0)

    def get_json(
        self,
        url: str,
        headers: dict[str, str],
        timeout: float,
    ) -> tuple[int, dict[str, Any] | None, str]:
        with self._lock:
            self.get_calls.append({"url": url, "headers": dict(headers), "timeout": timeout})
            for suffix, queue in self._get_responses.items():
                if url.endswith(suffix) and queue:
                    return queue.pop(0)
            return 404, None, ""


def _ok_conc_responses(n: int = 3) -> list[CAP.TransportResult]:
    return [
        _json_res(
            {
                "model": "deepseek-v4.1-flash",
                "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "OK"}}],
                "usage": {"prompt_tokens": 12, "completion_tokens": 2},
            }
        )
        for _ in range(n)
    ]


def _cand(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "domain": "relay.example.com",
        "origin": "https://relay.example.com",
        "api_key": "sk-test-secret-do-not-leak-99887766",
        "model": "deepseek-v4.1-flash",
        "rank": 1,
    }
    base.update(overrides)
    return base


def _json_res(obj: dict[str, Any], status: int = 200, dt: float = 0.42) -> CAP.TransportResult:
    return CAP.TransportResult(
        status_code=status,
        content_type="application/json",
        body_text=json.dumps(obj),
        t0=100.0,
        end_t=100.0 + dt,
    )


class ModelMatchTests(unittest.TestCase):
    def test_exact_and_version_suffix_match(self) -> None:
        self.assertTrue(CAP.evaluate_model_match("deepseek-v4.1-flash", "deepseek-v4-1-flash-261214"))
        self.assertTrue(CAP.evaluate_model_match("gpt-4o-mini", "gpt-4o-mini-2024-07-18"))
        self.assertTrue(CAP.evaluate_model_match("deepseek-v4.1-flash", "deepseek-chat"))

    def test_decorated_channel_prefix_same_family(self) -> None:
        self.assertTrue(CAP.evaluate_model_match("[薄荷奶绿]gemini-2.5-flash", "gemini-2.5-flash-preview-05-20"))
        self.assertTrue(CAP.evaluate_model_match("「Kiro自营次」claude-sonnet-4.5", "claude-sonnet-4-5-20250929"))
        self.assertTrue(CAP.evaluate_model_match("AWS-按量/claude-haiku-5-5", "claude-haiku-4-5-20251001"))

    def test_bait_and_switch_mismatch_detected(self) -> None:
        self.assertFalse(CAP.evaluate_model_match("deepseek-v4.1-flash", "gpt-3.5-turbo"))
        self.assertFalse(CAP.evaluate_model_match("claude-haiku-5-5", "qwen-turbo"))
        self.assertFalse(CAP.evaluate_model_match("gpt-4o-mini", "gpt-3.5-turbo"))
        self.assertFalse(CAP.evaluate_model_match("gpt-6-astra", "gpt-3.5-turbo-0125"))

    def test_missing_response_model_returns_none(self) -> None:
        self.assertIsNone(CAP.evaluate_model_match("deepseek-v4.1-flash", None))
        self.assertIsNone(CAP.evaluate_model_match("deepseek-v4.1-flash", ""))
        self.assertIsNone(CAP.evaluate_model_match("deepseek-v4.1-flash", "   "))


class PromptCacheExtractionTests(unittest.TestCase):
    def test_openai_cached_tokens_hit_and_miss(self) -> None:
        self.assertTrue(
            CAP.extract_prompt_cache_hit({"prompt_tokens": 1200, "prompt_tokens_details": {"cached_tokens": 1024}})
        )
        self.assertFalse(
            CAP.extract_prompt_cache_hit({"prompt_tokens": 1200, "prompt_tokens_details": {"cached_tokens": 0}})
        )

    def test_deepseek_prompt_cache_hit_tokens(self) -> None:
        self.assertTrue(
            CAP.extract_prompt_cache_hit({"prompt_tokens": 1200, "prompt_cache_hit_tokens": 1152})
        )
        self.assertFalse(
            CAP.extract_prompt_cache_hit({"prompt_tokens": 1200, "prompt_cache_hit_tokens": 0})
        )

    def test_anthropic_cache_read_input_tokens(self) -> None:
        self.assertTrue(
            CAP.extract_prompt_cache_hit({"input_tokens": 1200, "cache_read_input_tokens": 1080})
        )
        self.assertFalse(
            CAP.extract_prompt_cache_hit({"input_tokens": 1200, "cache_read_input_tokens": 0})
        )

    def test_missing_cache_fields_returns_none(self) -> None:
        self.assertIsNone(CAP.extract_prompt_cache_hit({"prompt_tokens": 1200, "completion_tokens": 6}))
        self.assertIsNone(CAP.extract_prompt_cache_hit({}))
        self.assertIsNone(CAP.extract_prompt_cache_hit(None))

    def test_cache_system_prefix_is_pure_ascii_and_exceeds_1024_tokens(self) -> None:
        prefix = CAP.CACHE_SYSTEM_PREFIX
        self.assertTrue(prefix.isascii())
        self.assertGreaterEqual(len(prefix) / 4.0, 1050.0)
        self.assertIsNone(CPT.SECRET.search(prefix))


class ProbeStationTests(unittest.TestCase):
    def test_probe_a_json_tool_call_pass_and_probe_b_cache_hit(self) -> None:
        probe_a = _json_res(
            {
                "id": "chatcmpl-1",
                "model": "deepseek-v4-1-flash-261214",
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "tool_calls",
                        "message": {
                            "role": "assistant",
                            "content": None,
                            "tool_calls": [
                                {
                                    "id": "call_1",
                                    "type": "function",
                                    "function": {"name": "get_server_time", "arguments": "{}"},
                                }
                            ],
                        },
                    }
                ],
            },
            dt=0.84,
        )
        probe_b1 = _json_res(
            {
                "model": "deepseek-v4-1-flash-261214",
                "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "R-001"}}],
                "usage": {"prompt_tokens": 1200, "completion_tokens": 3, "prompt_cache_hit_tokens": 0},
            }
        )
        probe_b2 = _json_res(
            {
                "model": "deepseek-v4-1-flash-261214",
                "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "R-002"}}],
                "usage": {"prompt_tokens": 1200, "completion_tokens": 3, "prompt_cache_hit_tokens": 1152},
            }
        )
        tr = ScriptedMockTransport([probe_a, probe_b1, probe_b2] + _ok_conc_responses(3))
        res = CAP.probe_station(_cand(), tr, timeout=12.0, cache_pause=0.0, billing_pause=0.0, now_fn=FIXED_NOW)

        self.assertTrue(res["retained"])
        self.assertEqual(len(tr.calls), 6)  # Probe A + B1 + B2 + 3x Probe C
        # Verify Probe B Round 1 & Round 2 share identical system prompt and max_tokens=8
        self.assertEqual(tr.calls[1]["payload"]["messages"][0]["content"], tr.calls[2]["payload"]["messages"][0]["content"])
        self.assertEqual(tr.calls[1]["payload"]["max_tokens"], 8)
        self.assertEqual(tr.calls[2]["payload"]["max_tokens"], 8)

        rec = res["record"]
        self.assertEqual(rec["probedAt"], "2026-12-20T20:00:00Z")
        self.assertEqual(rec["model"], "deepseek-v4.1-flash")
        self.assertTrue(rec["modelMatch"])
        self.assertTrue(rec["toolCallOk"])
        self.assertTrue(rec["promptCacheHit"])
        self.assertIsNone(rec["thinkingOk"])
        self.assertIsNone(rec["billingConsistent"])
        self.assertTrue(rec["concurrencyOk"])
        self.assertFalse(rec["rateLimited429"])
        self.assertIsNone(rec["context16kOk"])
        self.assertEqual(rec["ttftMs"], 840)
        self.assertEqual(rec["source"], "radar_cap_probe")

    def test_probe_a_sse_tool_call_and_reasoning_detected(self) -> None:
        sse_res = CAP.TransportResult(
            status_code=200,
            content_type="text/event-stream",
            sse_events=[
                (
                    {
                        "model": "deepseek-v4.1-flash",
                        "choices": [{"index": 0, "delta": {"reasoning_content": "Need time."}, "finish_reason": None}],
                    },
                    100.35,
                ),
                (
                    {
                        "model": "deepseek-v4.1-flash",
                        "choices": [
                            {
                                "index": 0,
                                "delta": {"tool_calls": [{"index": 0, "function": {"name": "get_server_"}}]},
                                "finish_reason": None,
                            }
                        ],
                    },
                    100.45,
                ),
                (
                    {
                        "model": "deepseek-v4.1-flash",
                        "choices": [
                            {
                                "index": 0,
                                "delta": {"tool_calls": [{"index": 0, "function": {"name": "time", "arguments": "{}"}}]},
                                "finish_reason": "tool_calls",
                            }
                        ],
                        "usage": {"completion_tokens": 12},
                    },
                    100.55,
                ),
            ],
            t0=100.0,
            end_t=100.56,
        )
        # Probe B omits cache fields -> promptCacheHit must remain None
        b1 = _json_res(
            {"choices": [{"message": {"content": "R-001"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 1200}}
        )
        b2 = _json_res(
            {"choices": [{"message": {"content": "R-002"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 1200}}
        )
        tr = ScriptedMockTransport([sse_res, b1, b2] + _ok_conc_responses(3))
        res = CAP.probe_station(_cand(), tr, cache_pause=0.0, billing_pause=0.0, now_fn=FIXED_NOW)

        rec = res["record"]
        self.assertTrue(rec["toolCallOk"])
        self.assertTrue(rec["modelMatch"])
        self.assertTrue(rec["thinkingOk"])
        self.assertIsNone(rec["promptCacheHit"])
        self.assertEqual(rec["ttftMs"], 350)
        self.assertIsNotNone(rec["tps"])

    def test_probe_a_swallowed_empty_stop_marks_tool_call_false(self) -> None:
        swallowed = _json_res(
            {
                "model": "deepseek-v4.1-flash",
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "stop",
                        "message": {"role": "assistant", "content": ""},
                    }
                ],
            }
        )
        b1 = _json_res({"choices": [{"message": {"content": "R-001"}, "finish_reason": "stop"}]})
        b2 = _json_res(
            {
                "choices": [{"message": {"content": "R-002"}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens_details": {"cached_tokens": 0}},
            }
        )
        tr = ScriptedMockTransport([swallowed, b1, b2] + _ok_conc_responses(3))
        res = CAP.probe_station(_cand(), tr, cache_pause=0.0, billing_pause=0.0, now_fn=FIXED_NOW)

        self.assertTrue(res["retained"])
        self.assertFalse(res["record"]["toolCallOk"])
        self.assertFalse(res["record"]["promptCacheHit"])
        self.assertTrue(res["record"]["modelMatch"])

    def test_probe_a_4xx_tools_unsupported_marks_false_and_skips_probe_b(self) -> None:
        err_400 = CAP.TransportResult(
            status_code=400,
            content_type="application/json",
            body_text='{"error":{"message":"This model does not support tools parameter","type":"invalid_request_error"}}',
            t0=100.0,
            end_t=100.2,
        )
        tr = ScriptedMockTransport([err_400])
        res = CAP.probe_station(_cand(), tr, cache_pause=0.0, billing_pause=0.0, now_fn=FIXED_NOW)

        self.assertEqual(len(tr.calls), 1)  # Probe B must NOT run
        self.assertTrue(res["retained"])
        self.assertFalse(res["record"]["toolCallOk"])
        self.assertIsNone(res["record"]["modelMatch"])
        self.assertIsNone(res["record"]["promptCacheHit"])

    def test_probe_a_timeout_5xx_and_auth_401_yield_unknown_not_retained(self) -> None:
        for res_a in (
            CAP.TransportResult(status_code=0, error_kind="timeout", t0=100.0, end_t=112.0),
            CAP.TransportResult(status_code=502, body_text="Bad Gateway", t0=100.0, end_t=101.0),
            CAP.TransportResult(status_code=401, body_text='{"error":"invalid api key"}', t0=100.0, end_t=100.2),
            CAP.TransportResult(
                status_code=403,
                body_text='{"error":{"message":"insufficient user quota for tools request"}}',
                t0=100.0,
                end_t=100.2,
            ),
        ):
            tr = ScriptedMockTransport([res_a])
            out = CAP.probe_station(_cand(), tr, cache_pause=0.0, billing_pause=0.0, now_fn=FIXED_NOW)
            self.assertEqual(len(tr.calls), 1)  # Probe B never runs
            self.assertFalse(out["retained"], f"Should not retain for {res_a}")

    def test_probe_a_reasoning_length_truncation_not_falsely_failed(self) -> None:
        trunc = _json_res(
            {
                "model": "deepseek-r1",
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "length",
                        "message": {"role": "assistant", "content": "", "reasoning_content": "Let me think..."},
                    }
                ],
            }
        )
        b1 = _json_res({"choices": [{"message": {"content": "R-001"}, "finish_reason": "stop"}]})
        b2 = _json_res({"choices": [{"message": {"content": "R-002"}, "finish_reason": "stop"}]})
        tr = ScriptedMockTransport([trunc, b1, b2] + _ok_conc_responses(3))
        res = CAP.probe_station(_cand(model="deepseek-r1"), tr, cache_pause=0.0, billing_pause=0.0, now_fn=FIXED_NOW)
        self.assertTrue(res["retained"])
        self.assertIsNone(res["record"]["toolCallOk"])
        self.assertTrue(res["record"]["thinkingOk"])
        self.assertTrue(res["record"]["modelMatch"])


class SecurityAndReadOnlyGuardTests(unittest.TestCase):
    def test_checked_json_blocks_secret_leaks_before_write(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out_path = Path(td) / "capability-fingerprints.json"
            clean_doc = CAP.build_output_document(
                attempted=2,
                by_domain={
                    "relay.example.com": {
                        "probedAt": "2026-12-20T20:00:00Z",
                        "model": "deepseek-v4.1-flash",
                        "modelMatch": True,
                        "toolCallOk": True,
                        "promptCacheHit": True,
                        "thinkingOk": None,
                        "billingConsistent": None,
                        "ttftMs": 500,
                        "tps": None,
                        "source": "radar_cap_probe",
                    }
                },
                now_fn=FIXED_NOW,
            )
            written = CAP.write_sanitized_output(clean_doc, out_path, secrets=["sk-secret-key-123456"])
            self.assertTrue(out_path.is_file())
            self.assertIn("capability_fingerprints_v1", written)

            # Leaking an sk- key, email, or explicit secret must raise ValueError and not overwrite
            for bad_val in ("sk-live9876543210", "owner@example.com", "customsecret999"):
                leaky_doc = json.loads(json.dumps(clean_doc))
                leaky_doc["byDomain"]["relay.example.com"]["model"] = bad_val
                bad_out = Path(td) / "should-not-exist.json"
                with self.assertRaises(ValueError):
                    CAP.write_sanitized_output(leaky_doc, bad_out, secrets=["customsecret999"])
                self.assertFalse(bad_out.exists())

    def test_urllib_transport_enforces_hard_max_tokens_cap(self) -> None:
        transport = CAP.UrllibTransport(proxy=None)
        with self.assertRaises(ValueError):
            transport.post_chat(
                "https://relay.example.com/v1/chat/completions",
                "sk-test-12345678",
                {"model": "deepseek-chat", "messages": [], "max_tokens": 64},
                timeout=5.0,
                stream=False,
            )

    def test_vault_opened_readonly_and_candidates_follow_stations_rank(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            db_path = root / "vault.db"
            conn = sqlite3.connect(db_path)
            conn.execute(
                "CREATE TABLE stations (domain TEXT, system_type TEXT, status TEXT, api_key TEXT, quota_info TEXT)"
            )
            conn.executemany(
                "INSERT INTO stations VALUES (?, ?, ?, ?, ?)",
                [
                    ("b.example.com", "new-api", "LOGGED_IN", "sk-key-b-12345678", '{"quota": 500000}'),
                    ("a.example.com", "sub2api", "LOGGED_IN", "sk-key-a-12345678", '{"balance": 1.5}'),
                    ("zero.example.com", "new-api", "LOGGED_IN", "sk-key-z-12345678", '{"quota": 0}'),
                    ("dead.example.com", "new-api", "LOGGED_IN", "sk-key-d-12345678", '{"quota": 500000}'),
                    ("agentied.top", "new-api", "LOGGED_IN", "sk-key-self-12345", '{"quota": 500000}'),
                ],
            )
            conn.commit()
            conn.close()

            # Verify strictly read-only open blocks writes
            with CAP.open_vault_readonly(db_path) as ro_conn:
                with self.assertRaises(sqlite3.OperationalError):
                    ro_conn.execute("UPDATE stations SET status='X'")

            stations_path = root / "stations.json"
            stations_path.write_text(
                json.dumps(
                    {
                        "schema": 1,
                        "rows": [
                            ["b.example.com", "B", "A", 90.0, 1, "active"],
                            ["a.example.com", "A", "A", 85.0, 1, "active"],
                            ["zero.example.com", "Z", "B", 80.0, 1, "active"],
                            ["dead.example.com", "D", "B", 79.0, 1, "active"],
                            ["agentied.top", "Self", "A", 99.0, 1, "active"],
                        ],
                    }
                ),
                encoding="utf-8",
            )
            pf_path = root / "postlogin.json"
            pf_path.write_text(
                json.dumps(
                    {
                        "stations": {
                            "b.example.com": {"l2_state": "ok", "l2_models": {"sample": ["gpt-4o-mini", "claude-opus-4-6"]}},
                            "a.example.com": {"l2_state": "ok", "l2_models": {"sample": ["deepseek-v4.1-flash"]}},
                            "zero.example.com": {"l2_state": "ok", "l2_models": {"sample": ["gpt-4o-mini"]}},
                            "dead.example.com": {"l2_state": "key_rejected", "l2_models": {"sample": ["gpt-4o-mini"]}},
                        }
                    }
                ),
                encoding="utf-8",
            )

            cands = CAP.load_candidates(
                vault_db=db_path,
                limit=10,
                stations_path=stations_path,
                postlogin_facts=pf_path,
                events_jsonl=root / "missing.jsonl",
                raw_dir=root / "missing_raw",
            )
            self.assertEqual([c["domain"] for c in cands], ["b.example.com", "a.example.com"])
            self.assertEqual(cands[0]["model"], "gpt-4o-mini")
            self.assertEqual(cands[1]["model"], "deepseek-v4.1-flash")


class BillingReconciliationAndErrorChargeTests(unittest.TestCase):
    def test_billing_reconciliation_normal_dark_2x_rounding_and_grey_zone(self) -> None:
        # Normal: actual matches expected -> True, ratio ~1.0
        ok, ratio = CAP.evaluate_billing_reconciliation(0.0102, 0.0100)
        self.assertTrue(ok)
        self.assertEqual(ratio, 1.02)

        # 2x dark deduction on sizable charge -> False, ratio 2.0
        ok, ratio = CAP.evaluate_billing_reconciliation(0.0200, 0.0100)
        self.assertFalse(ok)
        self.assertEqual(ratio, 2.0)

        # Short-request rounding tolerance: expected=0.0005, actual=0.0030 (diff $0.0025 <= $0.004) -> True!
        ok, ratio = CAP.evaluate_billing_reconciliation(0.0030, 0.0005)
        self.assertTrue(ok)
        self.assertEqual(ratio, 6.0)

        # Grey zone: expected=0.010, actual=0.017 (between 1.6x=0.016 and 1.8x=0.018) -> None
        ok, ratio = CAP.evaluate_billing_reconciliation(0.0170, 0.0100)
        self.assertIsNone(ok)
        self.assertIsNone(ratio)

        # Non-positive inputs -> None
        self.assertEqual(CAP.evaluate_billing_reconciliation(0.0, 0.01), (None, None))
        self.assertEqual(CAP.evaluate_billing_reconciliation(0.01, 0.0), (None, None))

    def test_read_live_quota_usd_new_api_cookie_billing_usage_token_and_sub2api(self) -> None:
        # 1) new-api /api/user/self via cookies_json + New-Api-User
        tr1 = ScriptedMockTransport(
            [],
            get_responses={
                "/api/user/self": [
                    (200, {"success": True, "data": {"quota": 1_000_000, "used_quota": 250_000, "group": "vip"}}, "")
                ]
            },
        )
        cookies = json.dumps([{"name": "session", "value": "sess_abc1234567890", "domain": "relay.example.com", "path": "/"}])
        q1 = CAP._read_live_quota_usd(
            "https://relay.example.com", "new-api", "sk-test-12345678", "42", None, cookies, None, 5.0, get_fn=tr1.get_json
        )
        self.assertEqual(q1, {"balance_usd": 2.0, "used_usd": 0.5, "source": "user_self", "group": "vip"})
        self.assertEqual(tr1.get_calls[0]["headers"]["New-Api-User"], "42")
        self.assertIn("session=sess_abc1234567890", tr1.get_calls[0]["headers"]["Cookie"])

        # 2) new-api fallback to /v1/dashboard/billing/usage (cents -> USD)
        tr2 = ScriptedMockTransport(
            [],
            get_responses={
                "/api/user/self": [(401, None, "")],
                "/v1/dashboard/billing/usage": [(200, {"total_usage": 125.5}, "")],
            },
        )
        q2 = CAP._read_live_quota_usd(
            "https://relay.example.com", "new-api", "sk-test-12345678", "42", None, cookies, None, 5.0, get_fn=tr2.get_json
        )
        self.assertEqual(q2, {"balance_usd": None, "used_usd": 1.255, "source": "billing_usage", "group": None})

        # 3) sub2api /api/v1/auth/me via access_token
        tr3 = ScriptedMockTransport(
            [],
            get_responses={"/api/v1/auth/me": [(200, {"code": 0, "data": {"balance": 3.75}}, "")]},
        )
        q3 = CAP._read_live_quota_usd(
            "https://sub.example.com", "sub2api", "sk-test-12345678", "7", "tok_live_987654321", None, None, 5.0, get_fn=tr3.get_json
        )
        self.assertEqual(q3, {"balance_usd": 3.75, "used_usd": None, "source": "sub2api_auth_me", "group": None})

    def test_probe_station_billing_reconciliation_dark_2x_and_normal_end_to_end(self) -> None:
        # 16K + Probe A/B/C total ~18,000 prompt tokens @ $1.00/M = $0.018 expected
        # Case A: station actually charges $0.038 (~2.1x) -> billingConsistent=False
        probe_a = _json_res(
            {
                "model": "claude-haiku-5-5",
                "choices": [
                    {
                        "finish_reason": "tool_calls",
                        "message": {
                            "content": None,
                            "tool_calls": [{"function": {"name": "get_server_time", "arguments": "{}"}}],
                        },
                    }
                ],
                "usage": {"prompt_tokens": 100, "completion_tokens": 10},
            }
        )
        b1 = _json_res(
            {"choices": [{"finish_reason": "stop", "message": {"content": "R-001"}}], "usage": {"prompt_tokens": 1200, "completion_tokens": 4}}
        )
        b2 = _json_res(
            {"choices": [{"finish_reason": "stop", "message": {"content": "R-002"}}], "usage": {"prompt_tokens": 1200, "completion_tokens": 4, "cache_read_input_tokens": 0}}
        )
        ctx_ok = _json_res(
            {
                "choices": [{"finish_reason": "stop", "message": {"content": "RADAR-7K9M2X4P"}}],
                "usage": {"prompt_tokens": 15464, "completion_tokens": 8},
            }
        )
        cand = _cand(
            model="claude-haiku-5-5",
            balance_usd=1.0,
            model_pricing={"kind": "token", "in_usd": 1.0, "out_usd": 5.0, "max_in_usd": 1.0, "max_out_usd": 5.0},
        )
        snapshots = [
            {"balance_usd": 1.000, "used_usd": 0.100, "source": "user_self", "group": "default"},
            {"balance_usd": 0.962, "used_usd": 0.138, "source": "user_self", "group": "default"},
        ]
        tr = ScriptedMockTransport([probe_a, b1, b2] + _ok_conc_responses(3) + [ctx_ok])
        res = CAP.probe_station(
            cand,
            tr,
            cache_pause=0.0,
            billing_pause=0.0,
            now_fn=FIXED_NOW,
            quota_reader=lambda _c, preferred_source=None: snapshots.pop(0),
            needle_code="RADAR-7K9M2X4P",
        )
        rec = res["record"]
        self.assertTrue(res["retained"])
        self.assertFalse(rec["billingConsistent"])
        self.assertGreaterEqual(rec["billingRatio"], 2.0)
        self.assertTrue(rec["context16kOk"])
        self.assertTrue(rec["concurrencyOk"])
        self.assertFalse(rec["rateLimited429"])

    def test_error_still_charged_detected_on_http_500_with_deduction(self) -> None:
        err_500 = CAP.TransportResult(status_code=500, body_text='{"error":"upstream crash"}', t0=100.0, end_t=100.4)
        snapshots = [
            {"balance_usd": 1.000, "used_usd": 0.000, "source": "user_self", "group": "default"},
            {"balance_usd": 0.998, "used_usd": 0.002, "source": "user_self", "group": "default"},
        ]
        tr = ScriptedMockTransport([err_500])
        res = CAP.probe_station(
            _cand(),
            tr,
            cache_pause=0.0,
            billing_pause=0.0,
            now_fn=FIXED_NOW,
            quota_reader=lambda _c, preferred_source=None: snapshots.pop(0),
        )
        self.assertEqual(len(tr.calls), 1)
        self.assertTrue(res["retained"])
        self.assertTrue(res["record"]["errorStillCharged"])

        # Same HTTP 500 with 0 deduction -> errorStillCharged=False, NOT retained
        snapshots_zero = [
            {"balance_usd": 1.000, "used_usd": 0.000, "source": "user_self", "group": "default"},
            {"balance_usd": 1.000, "used_usd": 0.000, "source": "user_self", "group": "default"},
        ]
        tr_zero = ScriptedMockTransport([err_500])
        res_zero = CAP.probe_station(
            _cand(),
            tr_zero,
            cache_pause=0.0,
            billing_pause=0.0,
            now_fn=FIXED_NOW,
            quota_reader=lambda _c, preferred_source=None: snapshots_zero.pop(0),
        )
        self.assertFalse(res_zero["retained"])


class ConcurrencyAndContext16kTests(unittest.TestCase):
    def test_concurrency_all_200_vs_429_vs_partial_5xx_vs_all_fail(self) -> None:
        # 3/3 HTTP 200 -> concurrencyOk=True, rateLimited429=False
        c_ok, rl, _, ok_n = CAP.evaluate_concurrency_results(_ok_conc_responses(3))
        self.assertTrue(c_ok)
        self.assertFalse(rl)
        self.assertEqual(ok_n, 3)

        # 2x 200 + 1x 429 -> concurrencyOk=False, rateLimited429=True
        r429 = CAP.TransportResult(status_code=429, body_text='{"error":"rate limit"}')
        c_ok, rl, _, ok_n = CAP.evaluate_concurrency_results(_ok_conc_responses(2) + [r429])
        self.assertFalse(c_ok)
        self.assertTrue(rl)
        self.assertEqual(ok_n, 2)

        # 1x 200 + 2x 502 -> concurrencyOk=None, rateLimited429=False
        r502 = CAP.TransportResult(status_code=502, body_text="Bad Gateway")
        c_ok, rl, _, ok_n = CAP.evaluate_concurrency_results(_ok_conc_responses(1) + [r502, r502])
        self.assertIsNone(c_ok)
        self.assertFalse(rl)

        # 0/3 200 (all 502/timeout) -> concurrencyOk=False
        r_to = CAP.TransportResult(status_code=0, error_kind="timeout")
        c_ok, rl, _, ok_n = CAP.evaluate_concurrency_results([r502, r_to, r_to])
        self.assertFalse(c_ok)
        self.assertFalse(rl)

    def test_context16k_prompt_length_needle_and_evaluator_cases(self) -> None:
        code = "RADAR-7K9M2X4P"
        prompt = CAP.build_context16k_prompt(code)
        self.assertTrue(prompt.isascii())
        self.assertGreaterEqual(len(prompt) / 4.0, 14500.0)
        self.assertLessEqual(len(prompt) / 4.0, 16000.0)
        self.assertIsNone(CPT.SECRET.search(prompt))
        pos_pct = prompt.find(code) / len(prompt)
        self.assertTrue(0.10 <= pos_pct <= 0.22)

        # 1) Needle hit -> True
        hit_res = _json_res({"choices": [{"finish_reason": "stop", "message": {"content": "RADAR-7K9M2X4P"}}], "usage": {"prompt_tokens": 15200, "completion_tokens": 6}})
        ok, usage, unacc = CAP.evaluate_context16k_result(hit_res, code)
        self.assertTrue(ok)
        self.assertEqual(usage, (15200, 6, 0))
        self.assertFalse(unacc)

        # 2) HTTP 400 context length exceeded -> False
        r400 = CAP.TransportResult(status_code=400, body_text='{"error":{"message":"This model maximum context length is 8192 tokens"}}')
        ok, _, _ = CAP.evaluate_context16k_result(r400, code)
        self.assertFalse(ok)

        # 3) HTTP 413 payload too large -> False
        r413 = CAP.TransportResult(status_code=413, body_text="Request Entity Too Large")
        ok, _, _ = CAP.evaluate_context16k_result(r413, code)
        self.assertFalse(ok)

        # 4) Valid text returned without the needle (forgotten / truncated) -> False
        miss_res = _json_res({"choices": [{"finish_reason": "stop", "message": {"content": "I cannot find any verification code in the document."}}]})
        ok, _, _ = CAP.evaluate_context16k_result(miss_res, code)
        self.assertFalse(ok)

        # 5) Timeout / HTTP 502 -> None (honest unknown)
        self.assertIsNone(CAP.evaluate_context16k_result(CAP.TransportResult(status_code=0, error_kind="timeout"), code)[0])
        self.assertIsNone(CAP.evaluate_context16k_result(CAP.TransportResult(status_code=502, body_text="Bad Gateway"), code)[0])

    def test_context16k_eligibility_budget_and_model_guard(self) -> None:
        self.assertTrue(CAP.is_context16k_eligible("deepseek-v4.1-flash", 0.20))
        self.assertTrue(CAP.is_context16k_eligible("gpt-4o-mini", 0.50))
        self.assertTrue(CAP.is_context16k_eligible("claude-haiku-5-5", 1.00))
        self.assertTrue(CAP.is_context16k_eligible("glm-5.3-flash", 0.25))
        self.assertTrue(CAP.is_context16k_eligible("qwen3-turbo", 0.30))
        # Low balance blocked
        self.assertFalse(CAP.is_context16k_eligible("deepseek-v4.1-flash", 0.19))
        self.assertFalse(CAP.is_context16k_eligible("deepseek-v4.1-flash", None))
        # Expensive / non-cheap models blocked
        self.assertFalse(CAP.is_context16k_eligible("claude-sonnet-5-5", 5.0))
        self.assertFalse(CAP.is_context16k_eligible("claude-opus-5-5", 5.0))
        self.assertFalse(CAP.is_context16k_eligible("gpt-5.6-sol", 5.0))

    def test_merge_existing_preserves_old_and_overlays_new_plus_pricing_lookup(self) -> None:
        merged = CAP.merge_existing_records(
            {
                "old.example.com": {"probedAt": "2026-12-20T19:00:00Z", "model": "gpt-4o-mini", "modelMatch": True, "toolCallOk": True},
                "both.example.com": {"probedAt": "2026-12-20T19:00:00Z", "model": "gpt-4o-mini", "billingConsistent": None},
            },
            {
                "both.example.com": {"probedAt": "2026-12-20T20:00:00Z", "model": "gpt-4o-mini", "billingConsistent": True, "billingRatio": 1.01},
                "new.example.com": {"probedAt": "2026-12-20T20:00:00Z", "model": "deepseek-chat", "concurrencyOk": True},
            },
        )
        self.assertEqual(sorted(merged.keys()), ["both.example.com", "new.example.com", "old.example.com"])
        self.assertTrue(merged["both.example.com"]["billingConsistent"])
        self.assertIsNone(merged["old.example.com"]["context16kOk"])
        self.assertTrue(merged["new.example.com"]["concurrencyOk"])

        # Verify lookup_model_pricing reads raw gz pricing cleanly
        with tempfile.TemporaryDirectory() as td:
            raw_dir = Path(td)
            raw_doc = {
                "status": {"quota_per_unit": 500000, "price": 7.0},
                "pricing": {
                    "group_ratio": {"default": 0.5, "vip": 0.25},
                    "data": [
                        {
                            "model_name": "deepseek-chat",
                            "quota_type": 0,
                            "model_ratio": 0.5,
                            "completion_ratio": 2.0,
                            "enable_groups": ["default", "vip"],
                        }
                    ],
                },
            }
            (raw_dir / "price.example.com.json.gz").write_bytes(gzip.compress(json.dumps(raw_doc).encode("utf-8")))
            pr = CAP.lookup_model_pricing(raw_dir, "price.example.com", "deepseek-chat", "default")
            self.assertIsNotNone(pr)
            self.assertEqual(pr["kind"], "token")
            # model_ratio=0.5 * 2.0 = $1.00/M * group_ratio=0.5 = $0.50/M in, $1.00/M out
            self.assertAlmostEqual(pr["in_usd"], 0.5, places=6)
            self.assertAlmostEqual(pr["out_usd"], 1.0, places=6)

            # Verify omitted default=1.0 in group_ratio does NOT fall back to discount group (0.075)
            omitted_def = {
                "status": {"quota_per_unit": 500000, "price": 1.0},
                "pricing": {
                    "group_ratio": {"Deepseek特价": 0.075},
                    "usable_group": {"Deepseek特价": "特价"},
                    "data": [
                        {
                            "model_name": "deepseek-v4.1-flash",
                            "quota_type": 0,
                            "billing_expr": 'tier("base", p * 2 + c * 8 + cr * 0.04)',
                            "enable_groups": ["default", "Deepseek特价"],
                        }
                    ],
                },
            }
            (raw_dir / "def1.example.com.json.gz").write_bytes(gzip.compress(json.dumps(omitted_def).encode("utf-8")))
            pr2 = CAP.lookup_model_pricing(raw_dir, "def1.example.com", "deepseek-v4.1-flash", "default")
            self.assertIsNotNone(pr2)
            self.assertEqual(pr2["group"], "default")
            self.assertAlmostEqual(pr2["in_usd"], 2.0, places=6)
            self.assertAlmostEqual(pr2["out_usd"], 8.0, places=6)


if __name__ == "__main__":
    unittest.main()
