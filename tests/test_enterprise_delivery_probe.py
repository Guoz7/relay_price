"""Offline unit tests for tools/probe_enterprise_delivery.py (Sprint #18-A).

100% offline mocked HTTP transport & temp SQLite DB — zero live network calls.
Run with:
  py -3.12 -m unittest tests/test_enterprise_delivery_probe.py -v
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
import probe_enterprise_delivery as EPD  # noqa: E402


FIXED_NOW = lambda: datetime(2026, 12, 21, 9, 0, 0, tzinfo=timezone.utc)


def _responses_sse_result(
    *,
    model: str = "gpt-6.3-astra",
    text: str = "S, R, P, Q.",
    in_toks: int = 60,
    out_toks: int = 80,
    rt: int | None = 40,
    dt: float = 0.5,
    ttft_dt: float = 0.15,
    incomplete: bool = False,
) -> EPD.TransportResult:
    t0 = 1000.0
    usage: dict[str, Any] = {
        "input_tokens": in_toks,
        "output_tokens": out_toks,
        "total_tokens": in_toks + out_toks,
    }
    if rt is not None:
        usage["output_tokens_details"] = {"reasoning_tokens": rt}
    end_type = "response.incomplete" if incomplete else "response.completed"
    events: list[tuple[dict[str, Any], float]] = [
        ({"type": "response.created", "response": {"id": "resp_1", "model": model}}, t0 + 0.05),
        ({"type": "response.output_text.delta", "delta": text}, t0 + ttft_dt),
        (
            {
                "type": end_type,
                "response": {
                    "id": "resp_1",
                    "model": model,
                    "output": [{"type": "message", "content": [{"type": "output_text", "text": text}]}],
                    "usage": usage,
                },
            },
            t0 + dt,
        ),
    ]
    return EPD.TransportResult(
        status_code=200,
        content_type="text/event-stream",
        sse_events=events,
        t0=t0,
        end_t=t0 + dt,
        used_proxy=True,
    )


def _chat_json_result(
    *,
    model: str = "gpt-6.3-astra",
    text: str = "5",
    in_toks: int = 50,
    out_toks: int = 40,
    rt: int | None = None,
    dt: float = 0.4,
) -> EPD.TransportResult:
    usage: dict[str, Any] = {
        "prompt_tokens": in_toks,
        "completion_tokens": out_toks,
        "total_tokens": in_toks + out_toks,
    }
    if rt is not None:
        usage["completion_tokens_details"] = {"reasoning_tokens": rt}
    body = {
        "id": "chatcmpl_1",
        "model": model,
        "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": text}}],
        "usage": usage,
    }
    return EPD.TransportResult(
        status_code=200,
        content_type="application/json",
        body_text=json.dumps(body),
        t0=1000.0,
        end_t=1000.0 + dt,
        used_proxy=False,
    )


class ScriptedTransport:
    """Thread-safe scripted mock transport enforcing token caps identically to UrllibTransport."""

    def __init__(
        self,
        handler: Any,
        get_responses: dict[str, list[tuple[int, dict[str, Any] | None, str]]] | None = None,
    ) -> None:
        self._handler = handler
        self._get_responses = {k: list(v) for k, v in (get_responses or {}).items()}
        self._lock = threading.Lock()
        self.calls: list[dict[str, Any]] = []
        self.get_calls: list[dict[str, Any]] = []
        self.proxy = "http://127.0.0.1:7890"

    def post_llm(
        self,
        url: str,
        api_key: str,
        payload: dict[str, Any],
        timeout: float,
        *,
        stream: bool = True,
        token_cap: int = EPD.HARD_EFFORT_IQ_MAX_TOKENS,
        prefer_proxy: bool | None = True,
        allow_fallback: bool = True,
    ) -> EPD.TransportResult:
        EPD.enforce_payload_token_cap(payload, token_cap)
        with self._lock:
            idx = len(self.calls)
            self.calls.append(
                {
                    "idx": idx,
                    "url": url,
                    "payload": payload,
                    "stream": stream,
                    "token_cap": token_cap,
                }
            )
        return self._handler(idx, url, payload)

    def get_json(
        self,
        url: str,
        headers: dict[str, str],
        timeout: float,
        prefer_proxy: bool | None = True,
    ) -> tuple[int, dict[str, Any] | None, str]:
        with self._lock:
            self.get_calls.append({"url": url, "headers": dict(headers)})
            for suffix, queue in self._get_responses.items():
                if url.endswith(suffix) and queue:
                    return queue.pop(0)
            return 404, None, ""


def _make_cand(raw_dir: Path, **overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "domain": "relay.example.com",
        "origin": "https://relay.example.com",
        "system_type": "new-api",
        "api_key": "sk-secret-do-not-ever-leak-99887766",
        "user_id": "42",
        "access_token": "eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjQ5OTk5OTk5OTl9.sig1234567890",
        "cookies_json": '[{"name":"session","value":"supersecretcookievalue123456","domain":"relay.example.com","path":"/"}]',
        "balance_usd": 1.0,
        "user_group": "default",
        "has_63": True,
        "has_6": True,
        "trafficRank": 50000,
        "score": 72.5,
        "topupPrice": 1.0,
        "market_quote_63": {"group": "default", "ratio": 0.1, "kind": 0, "inCny": 1.0, "outCny": 4.0, "cacheCny": 0.1},
        "market_quote_6": None,
        "model_chain": ["gpt-6.3-astra", "gpt-6-astra", "gpt-6.2-astra"],
        "raw_dir": raw_dir,
    }
    base.update(overrides)
    return base


class GroundTruthAndParserTests(unittest.TestCase):
    def test_dynamic_iq_answers_are_exact(self) -> None:
        self.assertEqual(EPD.compute_iq_q1_answer(), 5)
        self.assertEqual(EPD.IQ_Q1_EXPECTED, 5)
        self.assertEqual(EPD.compute_iq_q2_answer(), 269)
        self.assertEqual(EPD.IQ_Q2_EXPECTED, 269)
        self.assertEqual(269 % 7, 3)
        self.assertEqual(269 % 11, 5)
        # Ensure no smaller n > 200 satisfies both congruences
        for n in range(201, 269):
            self.assertFalse(n % 7 == 3 and n % 11 == 5)

    def test_verify_exact_int_answer(self) -> None:
        self.assertTrue(EPD.verify_exact_int_answer("5", 5))
        self.assertTrue(EPD.verify_exact_int_answer("`269`", 269))
        self.assertTrue(EPD.verify_exact_int_answer("The final answer is 269.", 269))
        self.assertTrue(EPD.verify_exact_int_answer("269, because 269 % 7 = 3 and 269 % 11 = 5.", 269))
        self.assertTrue(EPD.verify_exact_int_answer("Step 1: 22\nStep 5: 5\n5", 5))
        self.assertFalse(EPD.verify_exact_int_answer("213", 269))
        self.assertFalse(EPD.verify_exact_int_answer("15", 5))
        self.assertFalse(EPD.verify_exact_int_answer("", 5))

    def test_stress_prompt_size_and_secret_safety(self) -> None:
        est = len(EPD.STRESS_PROMPT) / 4.0
        self.assertGreaterEqual(est, 280.0)
        self.assertLessEqual(est, 460.0)
        self.assertTrue(EPD.STRESS_PROMPT.isascii())
        self.assertIsNone(CPT.SECRET.search(EPD.STRESS_PROMPT))

    def test_token_cap_guardrail(self) -> None:
        EPD.enforce_payload_token_cap({"max_output_tokens": 200}, EPD.HARD_EFFORT_IQ_MAX_TOKENS)
        EPD.enforce_payload_token_cap({"max_tokens": 96}, EPD.HARD_STRESS_MAX_TOKENS)
        with self.assertRaises(ValueError):
            EPD.enforce_payload_token_cap({"max_output_tokens": 201}, EPD.HARD_EFFORT_IQ_MAX_TOKENS)
        with self.assertRaises(ValueError):
            EPD.enforce_payload_token_cap({"max_tokens": 97}, EPD.HARD_STRESS_MAX_TOKENS)
        with self.assertRaises(ValueError):
            EPD.enforce_payload_token_cap({"model": "gpt-6.3-astra"}, EPD.HARD_STRESS_MAX_TOKENS)

    def test_model_mismatch_and_verdict_rules(self) -> None:
        self.assertFalse(EPD.is_model_mismatch("gpt-6.3-astra", "gpt-6.3-astra"))
        self.assertFalse(EPD.is_model_mismatch("gpt-6.3-astra", "gpt-6.3-astra-2026-12-01"))
        self.assertTrue(EPD.is_model_mismatch("gpt-6.3-astra", "gpt-4o-mini"))
        self.assertTrue(EPD.is_model_mismatch("gpt-6.3-astra", "gpt-3.5-turbo"))
        self.assertTrue(EPD.is_model_mismatch("gpt-6.3-astra", "deepseek-chat"))
        self.assertTrue(EPD.is_model_mismatch("gpt-6.3-astra", "qwen-max"))

        # Pass: effort scales & 2/2 IQ
        v_pass = EPD.evaluate_anti_downgrade(
            tested_model="gpt-6.3-astra", echo_model="gpt-6.3-astra",
            rt_low=24, rt_high=140, iq_passed=2, iq_total=2, iq_valid_replies=2,
            any_http_200=True, error_code=None,
        )
        self.assertEqual(v_pass["status"], "pass")
        self.assertEqual(v_pass["effortDelta"], 116)

        # Fail: model mismatch even with 2/2 IQ
        v_mis = EPD.evaluate_anti_downgrade(
            tested_model="gpt-6.3-astra", echo_model="gpt-4o-mini",
            rt_low=None, rt_high=None, iq_passed=2, iq_total=2, iq_valid_replies=2,
            any_http_200=True, error_code=None,
        )
        self.assertEqual(v_mis["status"], "fail")
        self.assertTrue(v_mis["modelMismatch"])

        # Fail: rtHigh == 0 with rtLow > 0
        v_rt0 = EPD.evaluate_anti_downgrade(
            tested_model="gpt-6.3-astra", echo_model="gpt-6.3-astra",
            rt_low=20, rt_high=0, iq_passed=2, iq_total=2, iq_valid_replies=2,
            any_http_200=True, error_code=None,
        )
        self.assertEqual(v_rt0["status"], "fail")

        # Suspect: rtLow == 0, rtHigh == 0, 2/2 IQ
        v_susp = EPD.evaluate_anti_downgrade(
            tested_model="gpt-6.3-astra", echo_model="gpt-6.3-astra",
            rt_low=0, rt_high=0, iq_passed=2, iq_total=2, iq_valid_replies=2,
            any_http_200=True, error_code=None,
        )
        self.assertEqual(v_susp["status"], "suspect")

        # Fail: 0/2 IQ with valid 200 replies
        v_iq0 = EPD.evaluate_anti_downgrade(
            tested_model="gpt-6.3-astra", echo_model="gpt-6.3-astra",
            rt_low=10, rt_high=50, iq_passed=0, iq_total=2, iq_valid_replies=2,
            any_http_200=True, error_code=None,
        )
        self.assertEqual(v_iq0["status"], "fail")

        # Error: no HTTP 200
        v_err = EPD.evaluate_anti_downgrade(
            tested_model="gpt-6.3-astra", echo_model=None,
            rt_low=None, rt_high=None, iq_passed=0, iq_total=2, iq_valid_replies=0,
            any_http_200=False, error_code="http_403",
        )
        self.assertEqual(v_err["status"], "error")
        self.assertEqual(v_err["errorCode"], "http_403")


class EndToEndStationProbeTests(unittest.TestCase):
    def test_full_blood_pass_3_8_15_waves_and_billing(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            raw_dir = Path(td)
            cand = _make_cand(raw_dir, balance_usd=1.0)

            def handler(idx: int, url: str, payload: dict[str, Any]) -> EPD.TransportResult:
                self.assertTrue(url.endswith("/v1/responses"))
                inp = str(payload.get("input") or "")
                eff = (payload.get("reasoning") or {}).get("effort")
                if "Four tasks" in inp and eff == "low":
                    return _responses_sse_result(text="S, R, P, Q.", in_toks=60, out_toks=50, rt=18, dt=0.4, ttft_dt=0.12)
                if "Four tasks" in inp and eff == "high":
                    return _responses_sse_result(text="S, R, P, Q.", in_toks=60, out_toks=160, rt=135, dt=0.9, ttft_dt=0.35, incomplete=True)
                if "range(1,6)" in inp:
                    return _responses_sse_result(text="5", in_toks=55, out_toks=35, rt=22, dt=0.3, ttft_dt=0.10)
                if "n % 7 == 3" in inp:
                    return _responses_sse_result(text="269", in_toks=45, out_toks=30, rt=20, dt=0.3, ttft_dt=0.10)
                # Stress wave calls (3 + 8 + 15 = 26)
                return _responses_sse_result(
                    text="- Bullet 1\n- Bullet 2\n- Bullet 3",
                    in_toks=350, out_toks=75, rt=10, dt=0.25, ttft_dt=0.08,
                )

            # Total tokens: in = 60+60+55+45 + 26*350 = 9320; out = 50+160+35+30 + 26*75 = 2225
            # Quoted price: $1/M in, $4/M out -> expected = 0.00932 + 0.0089 = $0.01822
            # Simulated actual deduction: $0.0190 (ratio = 1.04 <= 1.45 -> consistent)
            get_res = {
                "/api/user/self": [
                    (200, {"success": True, "data": {"quota": 500_000, "used_quota": 0, "group": "default"}}, ""),
                    (200, {"success": True, "data": {"quota": 490_500, "used_quota": 9_500, "group": "default"}}, ""),
                ]
            }
            tr = ScriptedTransport(handler, get_responses=get_res)
            rec = EPD.probe_station(cand, tr, timeout=10.0, billing_pause=0.0, wave_cooldown=0.0, now_fn=FIXED_NOW)

            self.assertEqual(rec["testedModel"], "gpt-6.3-astra")
            self.assertEqual(rec["protocol"], "responses")
            self.assertEqual(rec["antiDowngrade"]["status"], "pass")
            self.assertEqual(rec["antiDowngrade"]["rtLow"], 18)
            self.assertEqual(rec["antiDowngrade"]["rtHigh"], 135)
            self.assertEqual(rec["antiDowngrade"]["effortDelta"], 117)
            self.assertEqual(rec["antiDowngrade"]["iqPassed"], 2)

            # 4 Stage-2 calls + 3 + 8 + 15 = 30 total calls
            self.assertEqual(len(tr.calls), 30)
            st = rec["stress"]
            self.assertEqual(st["maxConcurrencyTested"], 15)
            self.assertEqual(st["maxConcurrencyPassed"], 15)
            self.assertIsNone(st["rateLimit429At"])
            self.assertGreater(st["measuredTpm"], 0)
            self.assertGreater(st["measuredAggTps"], 0)
            self.assertEqual(len(st["waves"]), 3)

            bl = rec["billing"]
            self.assertAlmostEqual(bl["actualSpendUsd"], 0.019, places=4)
            self.assertAlmostEqual(bl["expectedSpendUsd"], 0.01822, places=4)
            self.assertTrue(bl["billingConsistent"])
            self.assertLessEqual(bl["actualBillingRatio"], 1.1)

            # Verify zero secret leakage via CPT.checked_json
            out_path = raw_dir / "out.json"
            doc = EPD.build_output_document({rec["domain"]: rec}, now_fn=FIXED_NOW)
            raw_json = EPD.write_sanitized_output(doc, out_path, secrets=EPD._collect_candidate_secrets(cand))
            self.assertNotIn("sk-secret", raw_json)
            self.assertNotIn("supersecretcookievalue", raw_json)
            self.assertNotIn("eyJhbGci", raw_json)

    def test_wave_gating_429_breakpoint_and_balance_guards(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            raw_dir = Path(td)
            # Balance = $0.15 (>= 0.10 so Wave 2 runs, < 0.25 so Wave 3 MUST be skipped even if Wave 2 passes!)
            cand = _make_cand(raw_dir, balance_usd=0.15)

            def handler_low_bal(idx: int, url: str, payload: dict[str, Any]) -> EPD.TransportResult:
                inp = str(payload.get("input") or "")
                if "range(1,6)" in inp:
                    return _responses_sse_result(text="5", rt=20)
                if "n % 7 == 3" in inp:
                    return _responses_sse_result(text="269", rt=20)
                return _responses_sse_result(text="ok", rt=25)

            tr = ScriptedTransport(handler_low_bal)
            rec = EPD.probe_station(cand, tr, billing_pause=0.0, wave_cooldown=0.0, now_fn=FIXED_NOW)
            # 4 Stage-2 + 3 Wave1 + 8 Wave2 = 15 calls (Wave 3 skipped due to bal=$0.15 < $0.25!)
            self.assertEqual(len(tr.calls), 15)
            self.assertEqual(rec["stress"]["maxConcurrencyTested"], 8)
            self.assertEqual(rec["stress"]["maxConcurrencyPassed"], 8)

            # Now test 429 rate-limit breakpoint at Wave 2 (n=8)
            cand2 = _make_cand(raw_dir, balance_usd=2.0)
            wave2_seen = {"n": 0}
            lock = threading.Lock()

            def handler_429(idx: int, url: str, payload: dict[str, Any]) -> EPD.TransportResult:
                inp = str(payload.get("input") or "")
                if "Four tasks" in inp:
                    return _responses_sse_result(text="S, R, P, Q.", rt=30)
                if "range(1,6)" in inp:
                    return _responses_sse_result(text="5", rt=20)
                if "n % 7 == 3" in inp:
                    return _responses_sse_result(text="269", rt=20)
                # Wave 1 (idx 4,5,6) passes 3/3; Wave 2 (idx >= 7) hits 3x 429
                with lock:
                    wave2_seen["n"] += 1
                    cur = wave2_seen["n"]
                if cur <= 3:
                    return _responses_sse_result(text="- a\n- b\n- c", in_toks=350, out_toks=60)
                if cur <= 8:
                    return _responses_sse_result(text="- a\n- b\n- c", in_toks=350, out_toks=60)
                return EPD.TransportResult(status_code=429, body_text='{"error":{"message":"rate limit"}}')

            tr2 = ScriptedTransport(handler_429)
            rec2 = EPD.probe_station(cand2, tr2, billing_pause=0.0, wave_cooldown=0.0, now_fn=FIXED_NOW)
            # Wave 2 had 5/8 ok (< 7/8) and 3x 429 -> Wave 3 skipped!
            self.assertEqual(rec2["stress"]["maxConcurrencyTested"], 8)
            self.assertEqual(rec2["stress"]["maxConcurrencyPassed"], 3)
            self.assertEqual(rec2["stress"]["rateLimit429At"], 8)

    def test_responses_404_chat_fallback_and_model_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            raw_dir = Path(td)
            cand = _make_cand(raw_dir, balance_usd=0.08)

            def handler(idx: int, url: str, payload: dict[str, Any]) -> EPD.TransportResult:
                model = payload.get("model")
                # /v1/responses not supported -> 404
                if url.endswith("/v1/responses"):
                    return EPD.TransportResult(status_code=404, body_text="404 page not found")
                # gpt-6.3-astra missing on chat -> 404 model_not_found
                if model == "gpt-6.3-astra":
                    return EPD.TransportResult(status_code=404, body_text='{"error":{"code":"model_not_found"}}')
                # gpt-6-astra succeeds on chat!
                msg = payload["messages"][0]["content"]
                if "range(1,6)" in msg:
                    return _chat_json_result(model="gpt-6-astra", text="5", rt=18)
                if "n % 7 == 3" in msg:
                    return _chat_json_result(model="gpt-6-astra", text="269", rt=20)
                if payload.get("reasoning_effort") == "high":
                    return _chat_json_result(model="gpt-6-astra", text="S, R, P, Q.", rt=110)
                return _chat_json_result(model="gpt-6-astra", text="S, R, P, Q.", rt=22)

            tr = ScriptedTransport(handler)
            rec = EPD.probe_station(cand, tr, billing_pause=0.0, wave_cooldown=0.0, now_fn=FIXED_NOW)
            self.assertEqual(rec["testedModel"], "gpt-6-astra")
            self.assertEqual(rec["protocol"], "chat")
            self.assertEqual(rec["antiDowngrade"]["status"], "pass")
            # bal=0.08 < 0.10 -> Wave 2 skipped after Wave 1 (n=3) passed!
            self.assertEqual(rec["stress"]["maxConcurrencyTested"], 3)
            self.assertEqual(rec["stress"]["maxConcurrencyPassed"], 3)

    def test_error_charged_detection_and_zero_balance_skip(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            raw_dir = Path(td)
            cand = _make_cand(raw_dir, balance_usd=1.0)

            def handler_502(idx: int, url: str, payload: dict[str, Any]) -> EPD.TransportResult:
                return EPD.TransportResult(status_code=502, body_text="Bad Gateway")

            # Station returned 502 yet deducted $0.0020!
            get_res = {
                "/api/user/self": [
                    (200, {"success": True, "data": {"quota": 500_000, "used_quota": 0}}, ""),
                    (200, {"success": True, "data": {"quota": 499_000, "used_quota": 1_000}}, ""),
                ]
            }
            tr = ScriptedTransport(handler_502, get_responses=get_res)
            rec = EPD.probe_station(cand, tr, billing_pause=0.0, wave_cooldown=0.0, now_fn=FIXED_NOW)
            self.assertEqual(rec["antiDowngrade"]["status"], "error")
            self.assertEqual(rec["antiDowngrade"]["errorCode"], "http_502")
            self.assertTrue(rec["billing"]["errorCharged"])

    def test_candidate_loading_sorting_and_readonly_vault(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            snap_dir = root / "snap"
            snap_dir.mkdir()
            raw_dir = root / "raw"
            raw_dir.mkdir()
            vault_db = root / "vault.db"

            # Build stations.json (42-element rows)
            def _st_row(dom: str, score: float, status: str, rank: int | None, topup: float = 1.0) -> list[Any]:
                r = [None] * 42
                r[0] = dom
                r[1] = dom
                r[3] = score
                r[5] = status
                r[12] = rank
                r[17] = topup
                return r

            (snap_dir / "stations.json").write_text(
                json.dumps(
                    {
                        "schema": 1,
                        "rows": [
                            _st_row("a6only.example.com", 90.0, "active", 10000),
                            _st_row("b63lowrank.example.com", 70.0, "active", 50000),
                            _st_row("c63toprank.example.com", 65.0, "active", 20000),
                            _st_row("d63poor.example.com", 80.0, "active", 5000),
                            _st_row("e63highbal.example.com", 60.0, "active", 50000),
                        ],
                    }
                ),
                encoding="utf-8",
            )
            (snap_dir / "market-gpt-6.3-astra.json").write_text(
                json.dumps(
                    {
                        "schema": 1,
                        "slug": "gpt-6.3-astra",
                        "rows": [
                            [1, "default", 0.1, 0, 0, 1.0, 4.0, 0.1, None, 5.0, 90.0, 0],
                            [2, "default", 0.1, 0, 0, 1.0, 4.0, 0.1, None, 5.0, 90.0, 0],
                            [3, "default", 0.1, 0, 0, 1.0, 4.0, 0.1, None, 5.0, 90.0, 0],
                            [4, "default", 0.1, 0, 0, 1.0, 4.0, 0.1, None, 5.0, 90.0, 0],
                        ],
                    }
                ),
                encoding="utf-8",
            )
            (snap_dir / "market-gpt-6-astra.json").write_text(
                json.dumps(
                    {
                        "schema": 1,
                        "slug": "gpt-6-astra",
                        "rows": [[0, "default", 0.1, 0, 0, 1.0, 4.0, 0.1, None, 5.0, 90.0, 0]],
                    }
                ),
                encoding="utf-8",
            )

            con = sqlite3.connect(str(vault_db))
            con.execute(
                """CREATE TABLE stations (
                    domain TEXT PRIMARY KEY, origin TEXT, system_type TEXT, status TEXT,
                    user_id TEXT, access_token TEXT, api_key TEXT, quota_info TEXT, cookies_json TEXT
                )"""
            )
            con.executemany(
                "INSERT INTO stations VALUES (?,?,?,?,?,?,?,?,?)",
                [
                    ("a6only.example.com", "https://a6only.example.com", "new-api", "LOGGED_IN", "1", "", "sk-key-a6only-1234", '{"quota": 500000}', ""),
                    ("b63lowrank.example.com", "https://b63lowrank.example.com", "new-api", "LOGGED_IN", "2", "", "sk-key-b63-1234", '{"quota": 250000}', ""),
                    ("c63toprank.example.com", "https://c63toprank.example.com", "sub2api", "LOGGED_IN", "3", "", "sk-key-c63-1234", '{"balance": 0.5}', ""),
                    # Below $0.05 floor -> MUST be excluded!
                    ("d63poor.example.com", "https://d63poor.example.com", "new-api", "LOGGED_IN", "4", "", "sk-key-d63-1234", '{"quota": 10000}', ""),
                    ("e63highbal.example.com", "https://e63highbal.example.com", "new-api", "LOGGED_IN", "5", "", "sk-key-e63-1234", '{"quota": 2000000}', ""),
                ],
            )
            con.commit()
            con.close()

            cands = EPD.load_candidates(vault_db=vault_db, snap_dir=snap_dir, raw_dir=raw_dir, max_stations=10)
            doms = [c["domain"] for c in cands]
            # Order: 6.3 first (c63toprank rank 20000 -> e63highbal rank 50000 bal $4 -> b63lowrank rank 50000 bal $0.5),
            # then 6-only (a6only rank 10000); d63poor excluded (< $0.05)!
            self.assertEqual(
                doms,
                [
                    "c63toprank.example.com",
                    "e63highbal.example.com",
                    "b63lowrank.example.com",
                    "a6only.example.com",
                ],
            )

            # Verify open_vault_readonly rejects writes
            with EPD.open_vault_readonly(vault_db) as ro_con:
                with self.assertRaises(sqlite3.OperationalError):
                    ro_con.execute("DELETE FROM stations")


if __name__ == "__main__":
    unittest.main()
