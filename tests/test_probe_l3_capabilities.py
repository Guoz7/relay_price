"""Offline unit tests for tools/probe_l3_capabilities.py.

100% offline mocked HTTP transport & temp SQLite DB — zero live network calls.
Run with:
  py -3.12 -m unittest tests.test_probe_l3_capabilities -v
"""
from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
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
    """In-memory mock transport returning scripted TransportResult objects."""

    def __init__(self, responses: list[CAP.TransportResult]) -> None:
        self._responses = list(responses)
        self.calls: list[dict[str, Any]] = []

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
        tr = ScriptedMockTransport([probe_a, probe_b1, probe_b2])
        res = CAP.probe_station(_cand(), tr, timeout=12.0, cache_pause=0.0, now_fn=FIXED_NOW)

        self.assertTrue(res["retained"])
        self.assertEqual(len(tr.calls), 3)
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
        tr = ScriptedMockTransport([sse_res, b1, b2])
        res = CAP.probe_station(_cand(), tr, cache_pause=0.0, now_fn=FIXED_NOW)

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
        tr = ScriptedMockTransport([swallowed, b1, b2])
        res = CAP.probe_station(_cand(), tr, cache_pause=0.0, now_fn=FIXED_NOW)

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
        res = CAP.probe_station(_cand(), tr, cache_pause=0.0, now_fn=FIXED_NOW)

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
            out = CAP.probe_station(_cand(), tr, cache_pause=0.0, now_fn=FIXED_NOW)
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
        tr = ScriptedMockTransport([trunc, b1, b2])
        res = CAP.probe_station(_cand(model="deepseek-r1"), tr, cache_pause=0.0, now_fn=FIXED_NOW)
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


if __name__ == "__main__":
    unittest.main()
