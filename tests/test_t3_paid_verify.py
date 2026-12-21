"""Offline unit tests for Sprint #19-A: tools/probe_t3_paid_verify.py.

100% offline mocked HTTP transport — zero live network calls, zero vault DB access.
Run with:
  py -3.12 -m unittest tests/test_t3_paid_verify.py -v
"""
from __future__ import annotations

from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stdout
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402
import probe_enterprise_delivery as EPD  # noqa: E402
import probe_t3_paid_verify as T3  # noqa: E402


FIXED_NOW = lambda: datetime(2026, 12, 21, 9, 30, 0, tzinfo=timezone.utc)


def _responses_sse(
    *,
    model: str = "gpt-6.3-astra",
    text: str = "ok",
    in_toks: int = 60,
    out_toks: int = 40,
    cached_toks: int = 0,
    rt: int | None = 30,
    dt: float = 0.2,
    ttft_dt: float = 0.08,
) -> EPD.TransportResult:
    t0 = 1000.0
    usage: dict[str, Any] = {
        "input_tokens": in_toks,
        "output_tokens": out_toks,
        "total_tokens": in_toks + out_toks,
    }
    if cached_toks > 0:
        usage["input_tokens_details"] = {"cached_tokens": cached_toks}
    if rt is not None:
        usage["output_tokens_details"] = {"reasoning_tokens": rt}
    events: list[tuple[dict[str, Any], float]] = [
        ({"type": "response.created", "response": {"id": "resp_t3", "model": model}}, t0 + 0.02),
        ({"type": "response.output_text.delta", "delta": text}, t0 + ttft_dt),
        (
            {
                "type": "response.completed",
                "response": {
                    "id": "resp_t3",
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
        used_proxy=False,
    )


class MockT3Transport:
    """Thread-safe offline mock transport enforcing EPD token caps."""

    def __init__(
        self,
        post_handler: Any,
        *,
        subscription_usd: float | None = None,
        usage_cents_sequence: list[float] | None = None,
    ) -> None:
        self._post_handler = post_handler
        self._subscription_usd = subscription_usd
        self._usage_seq = list(usage_cents_sequence) if usage_cents_sequence is not None else None
        self._last_usage_cents = 0.0
        self._lock = threading.Lock()
        self.post_calls: list[dict[str, Any]] = []
        self.get_calls: list[dict[str, Any]] = []
        self.proxy = None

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
            idx = len(self.post_calls)
            self.post_calls.append(
                {
                    "idx": idx,
                    "url": url,
                    "payload": payload,
                    "token_cap": token_cap,
                }
            )
        return self._post_handler(idx, url, payload)

    def get_json(
        self,
        url: str,
        headers: dict[str, str],
        timeout: float,
        prefer_proxy: bool | None = True,
    ) -> tuple[int, dict[str, Any] | None, str]:
        with self._lock:
            self.get_calls.append({"url": url})
            if url.endswith("/v1/dashboard/billing/subscription"):
                if self._subscription_usd is None:
                    return 404, None, ""
                return 200, {"hard_limit_usd": self._subscription_usd}, ""
            if url.endswith("/v1/dashboard/billing/usage"):
                if self._usage_seq is None:
                    return 404, None, ""
                if self._usage_seq:
                    self._last_usage_cents = self._usage_seq.pop(0)
                return 200, {"total_usage": self._last_usage_cents}, ""
            return 404, None, ""


class TestT3RateAuditAndPrompts(unittest.TestCase):
    def test_real_topup_rate_audit_match_vs_hidden_fee_fail(self) -> None:
        # Exact match: paid 10 CNY, credited $10, claimed 1.0 -> match
        ok_exact = T3.audit_topup_rate(topup_cny=10.0, credited_usd=10.0, claimed_rate=1.0)
        self.assertEqual(ok_exact["effectiveRateCnyPerUsd"], 1.0)
        self.assertEqual(ok_exact["rateDriftPct"], 0.0)
        self.assertTrue(ok_exact["rateMatchesClaimed"])

        # Within +8% tolerance (+7.5%): still passes
        ok_tol = T3.audit_topup_rate(topup_cny=10.75, credited_usd=10.0, claimed_rate=1.0)
        self.assertEqual(ok_tol["effectiveRateCnyPerUsd"], 1.075)
        self.assertTrue(ok_tol["rateMatchesClaimed"])

        # Hidden fee >8% (+15%): paid 11.5 CNY for $10 when claiming 1.0 CNY/USD -> FAIL!
        fail_fee = T3.audit_topup_rate(topup_cny=11.5, credited_usd=10.0, claimed_rate=1.0)
        self.assertEqual(fail_fee["effectiveRateCnyPerUsd"], 1.15)
        self.assertEqual(fail_fee["rateDriftPct"], 15.0)
        self.assertFalse(fail_fee["rateMatchesClaimed"])

        # Extreme hidden 7.3x FX trap when claiming 1.0 CNY/USD -> FAIL!
        fail_fx = T3.audit_topup_rate(topup_cny=73.0, credited_usd=10.0, claimed_rate=1.0)
        self.assertEqual(fail_fx["effectiveRateCnyPerUsd"], 7.3)
        self.assertFalse(fail_fx["rateMatchesClaimed"])

    def test_32k_needle_and_cache_prompts_size_depth_and_secret_safety(self) -> None:
        prompt32k, phrase = T3.build_32k_needle_prompt("relay.example.com", salt="t3-unit")
        # Roughly ~32,000+ tokens (~128K-160K ASCII chars)
        est_tokens = len(prompt32k) / 4.2
        self.assertGreaterEqual(est_tokens, 30_000)
        self.assertTrue(prompt32k.isascii())
        self.assertIsNone(CPT.SECRET.search(prompt32k))
        self.assertIsNone(CPT.SECRET.search(phrase))
        self.assertTrue(phrase.startswith("NEEDLE-"))
        pos_ratio = prompt32k.index(phrase) / len(prompt32k)
        self.assertGreater(pos_ratio, 0.55)
        self.assertLess(pos_ratio, 0.75)

        cache_p = T3.build_cache_prefix_prompt("relay.example.com", run_tag="t3unit")
        self.assertGreaterEqual(len(cache_p) / 4.2, 2_500)
        self.assertTrue(cache_p.isascii())
        self.assertIsNone(CPT.SECRET.search(cache_p))


class TestT3PaidVerifyEndToEnd(unittest.TestCase):
    def test_full_pass_all_five_checks_and_subscription_lookup(self) -> None:
        domain = "paid-pass.example.com"
        secret_key = "sk-live-supersecret-t3-test-key-987654321"
        expected_prompt32k, expected_phrase = T3.build_32k_needle_prompt(domain, salt="t3-run1")
        cache_calls = {"n": 0}

        def handler(idx: int, url: str, payload: dict[str, Any]) -> EPD.TransportResult:
            inp = str(payload.get("input") or "")
            eff = (payload.get("reasoning") or {}).get("effort")
            if "Four tasks" in inp and eff == "low":
                return _responses_sse(text="S, R, P, Q.", in_toks=60, out_toks=40, rt=18)
            if "Four tasks" in inp and eff == "high":
                return _responses_sse(text="S, R, P, Q.", in_toks=60, out_toks=140, rt=125)
            if "range(1,6)" in inp:
                return _responses_sse(text="5", in_toks=55, out_toks=25, rt=20)
            if "n % 7 == 3" in inp:
                return _responses_sse(text="269", in_toks=45, out_toks=25, rt=22)
            if "AUDIT-CHECKPOINT" in inp:
                self.assertEqual(payload.get("max_output_tokens"), T3.HARD_NEEDLE_MAX_TOKENS)
                self.assertIn(expected_phrase, inp)
                return _responses_sse(text=expected_phrase, in_toks=33_200, out_toks=14, rt=0)
            if "enterprise gateway delivery handbook" in inp:
                self.assertEqual(payload.get("max_output_tokens"), T3.HARD_CACHE_MAX_TOKENS)
                cache_calls["n"] += 1
                if cache_calls["n"] == 1:
                    return _responses_sse(text="45", in_toks=3_100, out_toks=6, cached_toks=0, rt=0)
                return _responses_sse(text="45", in_toks=3_100, out_toks=6, cached_toks=2_800, rt=0)
            # Concurrency waves (10 + 20)
            return _responses_sse(text="- A\n- B\n- C", in_toks=350, out_toks=70, rt=8)

        # Usage readings (in cents):
        # [start=100.0, before_needle=100.4, before_cache=108.6,
        #  before_c1=108.6, after_c1=109.6 (+1.0c), after_c2=109.8 (+0.2c -> 80% cache discount!),
        #  before_w10=109.8, after_w10=111.3, before_w20=111.3, after_w20=114.3, final=114.3]
        tr = MockT3Transport(
            handler,
            subscription_usd=10.0,  # Queried from /v1/dashboard/billing/subscription!
            usage_cents_sequence=[100.0, 100.4, 108.6, 108.6, 109.6, 109.8, 109.8, 111.3, 111.3, 114.3, 114.3],
        )

        rec = T3.run_t3_paid_verify(
            domain=domain,
            api_key=secret_key,
            transport=tr,
            model="gpt-6.3-astra",
            group="vip-full",
            topup_cny=10.0,
            credited_usd=None,
            claimed_rate=1.0,
            budget_usd=0.50,
            waves=[10, 20],
            run_tag="run1",
            wave_cooldown=0.0,
            now_fn=FIXED_NOW,
        )

        self.assertEqual(rec["status"], "pass")
        self.assertEqual(rec["creditedUsd"], 10.0)
        self.assertEqual(rec["effectiveRateCnyPerUsd"], 1.0)
        self.assertTrue(rec["rateMatchesClaimed"])
        self.assertEqual(rec["antiDowngradeStatus"], "pass")
        self.assertEqual(rec["rtLow"], 18)
        self.assertEqual(rec["rtHigh"], 125)
        self.assertEqual(rec["iqPassed"], 2)
        self.assertTrue(rec["context32kOk"])
        self.assertEqual(rec["context32kInputTokens"], 33_200)
        self.assertTrue(rec["cacheHitVerified"])
        self.assertEqual(rec["cacheCachedTokens"], 2_800)
        self.assertTrue(rec["cacheBillingDiscountOk"])
        self.assertEqual(rec["maxConcurrencyPassed"], 20)
        self.assertIsNone(rec["rateLimit429At"])
        self.assertGreater(rec["sustainedTpm"], 0)
        self.assertGreater(rec["sustainedAggTps"], 0)
        self.assertAlmostEqual(rec["spendUsd"], 0.143, places=3)
        self.assertFalse(rec["budgetStopped"])
        self.assertEqual(len(tr.post_calls), 4 + 1 + 2 + 10 + 20)

    def test_anti_downgrade_fail_and_hidden_rate_fee_fail(self) -> None:
        domain = "downgrade-fee.example.com"
        secret_key = "sk-test-downgrade-key-445566"

        def handler(idx: int, url: str, payload: dict[str, Any]) -> EPD.TransportResult:
            inp = str(payload.get("input") or "")
            # Downgraded: echoes gpt-4o-mini + wrong IQ answers
            if "Four tasks" in inp:
                return _responses_sse(model="gpt-4o-mini", text="P, Q, R, S", rt=0)
            if "range(1,6)" in inp:
                return _responses_sse(model="gpt-4o-mini", text="99", rt=0)
            if "n % 7 == 3" in inp:
                return _responses_sse(model="gpt-4o-mini", text="205", rt=0)
            if "AUDIT-CHECKPOINT" in inp:
                return _responses_sse(model="gpt-4o-mini", text="NOT FOUND", in_toks=32_000, out_toks=5, rt=0)
            return _responses_sse(model="gpt-4o-mini", text="ok", in_toks=300, out_toks=20, rt=0)

        tr = MockT3Transport(handler)
        rec = T3.run_t3_paid_verify(
            domain=domain,
            api_key=secret_key,
            transport=tr,
            topup_cny=12.0,
            credited_usd=10.0,
            claimed_rate=1.0,  # +20% hidden fee!
            budget_usd=0.50,
            waves=[4],
            run_tag="dg1",
            wave_cooldown=0.0,
            now_fn=FIXED_NOW,
        )
        self.assertEqual(rec["status"], "fail")
        self.assertFalse(rec["rateMatchesClaimed"])
        self.assertEqual(rec["antiDowngradeStatus"], "fail")
        self.assertTrue(rec["modelMismatch"])
        self.assertFalse(rec["context32kOk"])

    def test_32k_context_truncation_fail_on_wrong_answer_or_truncated_usage(self) -> None:
        domain = "trunc.example.com"
        secret_key = "sk-test-trunc-key-112233"
        _, expected_phrase = T3.build_32k_needle_prompt(domain, salt="t3-tr1")

        # Case A: model claims passphrase not found due to silent truncation
        def handler_missing(idx: int, url: str, payload: dict[str, Any]) -> EPD.TransportResult:
            inp = str(payload.get("input") or "")
            eff = (payload.get("reasoning") or {}).get("effort")
            if "Four tasks" in inp:
                return _responses_sse(text="S, R, P, Q.", rt=120 if eff == "high" else 15)
            if "range(1,6)" in inp:
                return _responses_sse(text="5", rt=20)
            if "n % 7 == 3" in inp:
                return _responses_sse(text="269", rt=20)
            if "AUDIT-CHECKPOINT" in inp:
                return _responses_sse(text="I cannot find any checkpoint.", in_toks=8_192, out_toks=10, rt=0)
            return _responses_sse(text="45", in_toks=3_000, out_toks=10, cached_toks=2_500, rt=0)

        rec_a = T3.run_t3_paid_verify(
            domain=domain,
            api_key=secret_key,
            transport=MockT3Transport(handler_missing),
            budget_usd=0.50,
            waves=[4],
            run_tag="tr1",
            wave_cooldown=0.0,
            now_fn=FIXED_NOW,
        )
        self.assertFalse(rec_a["context32kOk"])
        self.assertEqual(rec_a["status"], "fail")

        # Case B: lucky/hallucinated reply yet API reports only 4096 input tokens (< 16K floor) -> FAIL!
        def handler_short_usage(idx: int, url: str, payload: dict[str, Any]) -> EPD.TransportResult:
            inp = str(payload.get("input") or "")
            eff = (payload.get("reasoning") or {}).get("effort")
            if "Four tasks" in inp:
                return _responses_sse(text="S, R, P, Q.", rt=120 if eff == "high" else 15)
            if "range(1,6)" in inp:
                return _responses_sse(text="5", rt=20)
            if "n % 7 == 3" in inp:
                return _responses_sse(text="269", rt=20)
            if "AUDIT-CHECKPOINT" in inp:
                return _responses_sse(text=expected_phrase, in_toks=4_096, out_toks=10, rt=0)
            return _responses_sse(text="45", in_toks=3_000, out_toks=10, cached_toks=2_500, rt=0)

        rec_b = T3.run_t3_paid_verify(
            domain=domain,
            api_key=secret_key,
            transport=MockT3Transport(handler_short_usage),
            budget_usd=0.50,
            waves=[4],
            run_tag="tr1",
            wave_cooldown=0.0,
            now_fn=FIXED_NOW,
        )
        self.assertFalse(rec_b["context32kOk"])
        self.assertEqual(rec_b["status"], "fail")

    def test_prompt_cache_fake_billing_no_discount_fails(self) -> None:
        domain = "fakecache.example.com"
        secret_key = "sk-test-fakecache-key-7788"
        _, expected_phrase = T3.build_32k_needle_prompt(domain, salt="t3-fc1")
        cache_calls = {"n": 0}

        def handler(idx: int, url: str, payload: dict[str, Any]) -> EPD.TransportResult:
            inp = str(payload.get("input") or "")
            eff = (payload.get("reasoning") or {}).get("effort")
            if "Four tasks" in inp:
                return _responses_sse(text="S, R, P, Q.", rt=110 if eff == "high" else 15)
            if "range(1,6)" in inp:
                return _responses_sse(text="5", rt=20)
            if "n % 7 == 3" in inp:
                return _responses_sse(text="269", rt=20)
            if "AUDIT-CHECKPOINT" in inp:
                return _responses_sse(text=expected_phrase, in_toks=32_500, out_toks=10, rt=0)
            if "enterprise gateway delivery handbook" in inp:
                cache_calls["n"] += 1
                ct = 0 if cache_calls["n"] == 1 else 2_900
                return _responses_sse(text="45", in_toks=3_100, out_toks=6, cached_toks=ct, rt=0)
            return _responses_sse(text="- A\n- B\n- C", in_toks=350, out_toks=50, rt=0)

        # req #1 cost = 1.0c (10 -> 11), req #2 ALSO charged full 1.0c (11 -> 12) despite cached_tokens=2900!
        tr = MockT3Transport(
            handler,
            usage_cents_sequence=[0.0, 0.5, 10.0, 10.0, 11.0, 12.0, 12.0, 13.0, 13.0],
        )
        rec = T3.run_t3_paid_verify(
            domain=domain,
            api_key=secret_key,
            transport=tr,
            budget_usd=0.50,
            waves=[4],
            run_tag="fc1",
            wave_cooldown=0.0,
            now_fn=FIXED_NOW,
        )
        self.assertTrue(rec["cacheHitVerified"])
        self.assertFalse(rec["cacheBillingDiscountOk"])
        self.assertEqual(rec["status"], "fail")

    def test_budget_cap_hard_stop_before_next_concurrency_wave(self) -> None:
        domain = "budgetcap.example.com"
        secret_key = "sk-test-budgetcap-key-5566"
        _, expected_phrase = T3.build_32k_needle_prompt(domain, salt="t3-bc1")

        def handler(idx: int, url: str, payload: dict[str, Any]) -> EPD.TransportResult:
            inp = str(payload.get("input") or "")
            eff = (payload.get("reasoning") or {}).get("effort")
            if "Four tasks" in inp:
                return _responses_sse(text="S, R, P, Q.", rt=100 if eff == "high" else 15)
            if "range(1,6)" in inp:
                return _responses_sse(text="5", rt=20)
            if "n % 7 == 3" in inp:
                return _responses_sse(text="269", rt=20)
            if "AUDIT-CHECKPOINT" in inp:
                return _responses_sse(text=expected_phrase, in_toks=32_000, out_toks=10, rt=0)
            if "enterprise gateway delivery handbook" in inp:
                return _responses_sse(text="45", in_toks=3_100, out_toks=6, cached_toks=2_500, rt=0)
            return _responses_sse(text="- A\n- B\n- C", in_toks=350, out_toks=60, rt=0)

        # Budget = $0.25 (25 cents).
        # After Check 1-4: spend = 12c ($0.12).
        # Wave 10 launches (10 * est <= $0.13 remaining), actual spend jumps to 22c ($0.22 -> observed $0.01/req).
        # Before Wave 20: $0.22 + 20 * $0.01 = $0.42 > $0.25 -> MUST hard-stop BEFORE launching Wave 20!
        tr = MockT3Transport(
            handler,
            usage_cents_sequence=[
                0.0,   # start
                0.5,   # before needle
                9.5,   # before cache
                9.5,   # before c1
                11.5,  # after c1
                12.0,  # after c2 (discount ok)
                12.0,  # before wave 10
                22.0,  # after wave 10 (delta = $0.10 -> $0.01/req)
                22.0,  # before wave 20 -> triggers hard stop!
                22.0,  # final
            ],
        )
        rec = T3.run_t3_paid_verify(
            domain=domain,
            api_key=secret_key,
            transport=tr,
            budget_usd=0.25,
            waves=[10, 20, 30],
            run_tag="bc1",
            wave_cooldown=0.0,
            now_fn=FIXED_NOW,
        )
        self.assertTrue(rec["budgetStopped"])
        self.assertEqual(rec["budgetStoppedStage"], "stress_wave")
        self.assertEqual(rec["budgetStoppedAtWave"], 20)
        self.assertEqual(rec["maxConcurrencyTested"], 10)
        self.assertEqual(rec["maxConcurrencyPassed"], 10)
        # Verify Wave 20 and Wave 30 were NEVER called! (4 + 1 + 2 + 10 = 17 calls total)
        self.assertEqual(len(tr.post_calls), 17)
        self.assertLessEqual(rec["spendUsd"], 0.25)

    def test_secret_scrubbing_atomic_merge_and_cli_key_guards(self) -> None:
        secret_key = "sk-never-ever-leak-this-secret-9988776655"
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            out_path = tmp / "t3-paid-verify-results.json"

            # Pre-seed an existing verified domain to confirm atomic merge preserves it
            out_path.write_text(
                json.dumps(
                    {
                        "schema": T3.SCHEMA_VERSION,
                        "generatedAt": "2026-12-20T00:00:00Z",
                        "byDomain": {"existing.example.com": {"domain": "existing.example.com", "status": "pass", "spendUsd": 0.1}},
                    }
                ),
                encoding="utf-8",
            )

            _, expected_phrase = T3.build_32k_needle_prompt("fresh.example.com", salt="t3-sec1")

            def handler(idx: int, url: str, payload: dict[str, Any]) -> EPD.TransportResult:
                inp = str(payload.get("input") or "")
                eff = (payload.get("reasoning") or {}).get("effort")
                if "Four tasks" in inp:
                    return _responses_sse(text="S, R, P, Q.", rt=100 if eff == "high" else 15)
                if "range(1,6)" in inp:
                    return _responses_sse(text="5", rt=20)
                if "n % 7 == 3" in inp:
                    return _responses_sse(text="269", rt=20)
                if "AUDIT-CHECKPOINT" in inp:
                    return _responses_sse(text=expected_phrase, in_toks=32_000, out_toks=10, rt=0)
                return _responses_sse(text="45", in_toks=3_000, out_toks=10, cached_toks=2_500, rt=0)

            rec = T3.run_t3_paid_verify(
                domain="fresh.example.com",
                api_key=secret_key,
                transport=MockT3Transport(handler),
                budget_usd=0.50,
                waves=[4],
                run_tag="sec1",
                wave_cooldown=0.0,
                now_fn=FIXED_NOW,
            )
            doc, pretty = T3.atomic_merge_write_t3_result(rec, out_path, secrets=[secret_key], now_fn=FIXED_NOW)
            self.assertIn("existing.example.com", doc["byDomain"])
            self.assertIn("fresh.example.com", doc["byDomain"])
            self.assertNotIn(secret_key, pretty)
            self.assertIsNone(CPT.SECRET.search(pretty))

            # Poisoning record with secret MUST be blocked before write
            bad_rec = dict(rec, group=secret_key)
            with self.assertRaises(ValueError):
                T3.atomic_merge_write_t3_result(bad_rec, out_path, secrets=[secret_key])

            # Key loading via file & env works and rejects missing/empty sources
            key_file = tmp / "key.txt"
            key_file.write_text(f"# comment\n{secret_key}\n", encoding="utf-8")
            self.assertEqual(T3.load_api_key(api_key_file=key_file), secret_key)
            with self.assertRaises(ValueError):
                T3.load_api_key()
            os.environ["T3_TEST_UNIT_KEY_ENV"] = secret_key
            try:
                self.assertEqual(T3.load_api_key(api_key_env="T3_TEST_UNIT_KEY_ENV"), secret_key)
            finally:
                os.environ.pop("T3_TEST_UNIT_KEY_ENV", None)

            # Dry-run CLI outputs clean JSON plan without needing network or leaking secret
            buf = io.StringIO()
            with redirect_stdout(buf):
                rc = T3.main([
                    "--domain", "fresh.example.com",
                    "--topup-cny", "10",
                    "--credited-usd", "10",
                    "--claimed-rate", "1.0",
                    "--budget-usd", "0.40",
                    "--waves", "10,20",
                    "--dry-run",
                ])
            self.assertEqual(rc, 0)
            dry_out = json.loads(buf.getvalue())
            self.assertTrue(dry_out["dryRun"])
            self.assertEqual(dry_out["domain"], "fresh.example.com")
            self.assertEqual(dry_out["waves"], [10, 20])
            self.assertTrue(dry_out["rateAuditPreview"]["rateMatchesClaimed"])


if __name__ == "__main__":
    unittest.main()
