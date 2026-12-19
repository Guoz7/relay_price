"""Unit tests for Stage 1 wholesale dual-track screening, SPOF detection, and Stage 3 native Gemini acceptance."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from procurement.lib.loader import SnapshotBundle
from procurement.lib.manifest import scan_dir_for_secret_leaks
from procurement.lib.rfq import validate_rfq
from procurement.stages.stage0_rfq import run_stage0
from procurement.stages.stage1_shortlist import (
    classify_quote_track,
    run_stage1,
)
from procurement.stages.stage3_benchmark import (
    ENTERPRISE_BENCHMARK_CASES,
    GEMINI_WHOLESALE_BENCHMARK_CASES,
    _gemini_generate_url,
    run_stage3_benchmark,
)
from procurement.tests.test_stage1_2 import _base_rfq_dict, _make_quote, _make_station


class TestWholesaleGeminiStage1And3(unittest.TestCase):
    def test_rfq_validation_wholesale_mode(self) -> None:
        rfq = _base_rfq_dict(
            procurement_mode="wholesale",
            wholesale={
                "enabled": True,
                "dual_track": True,
                "allowed_tracks": ["track_a_official_enterprise", "track_b_aistudio_pool"],
                "track_a_max_price_ratio_vs_official": 1.2,
                "track_b_max_price_ratio_vs_official": 0.65,
                "ignore_retail_monthly_cap_for_track_a": True,
                "detect_build_version_spof": True,
            },
        )
        ok, errs, norm = validate_rfq(rfq)
        self.assertTrue(ok, errs)
        self.assertEqual(norm["procurement_mode"], "wholesale")
        self.assertEqual(norm["wholesale"]["track_a_max_price_ratio_vs_official"], 1.2)

        bad = _base_rfq_dict(procurement_mode="invalid_mode")
        ok2, errs2, _ = validate_rfq(bad)
        self.assertFalse(ok2)
        self.assertTrue(any("procurement_mode" in e for e in errs2))

    def test_stage1_wholesale_dual_track_spof_replay_and_zero_bias(self) -> None:
        # Official hub priced near post-Dec-1 official ($4/$20 -> ~29.2/146 CNY);
        # retail monthly ceiling would kill it, but wholesale Track A keeps it!
        st_official = _make_station(
            "official-hub.example.com",
            traffic_rank=8_000,
            model_count=450,
            domain_age_days=900,
            uptime30d=99.8,
            median_ms=420.0,
            rate_grade="L-B",
            support_grade="FULL",
            channel_tags=["cloud_enterprise", "official_direct"],
            pay_methods=["alipay", "bank_transfer"],
            notice_excerpt="支持企业公对公转账、开具增值税发票与高并发定制",
        )
        st_official["version"] = "v35.9.7"

        # Multi-group hub with both a Vertex group and a reverse group -> selects Vertex for Track A
        st_multi = _make_station(
            "multi-hub.example.com",
            traffic_rank=25_000,
            model_count=380,
            domain_age_days=650,
            uptime30d=99.5,
            median_ms=600.0,
            rate_grade="L-B",
            support_grade="BASIC",
            channel_tags=["official_direct", "official_reverse"],
            pay_methods=["alipay", "bank_transfer"],
            notice_excerpt="企业专享分组支持发票",
        )
        st_multi["version"] = "v2026-12-2"

        # Two AI Studio commercial pool stations sharing exact build version -> Track B + SPOF warning!
        st_pool_a = _make_station(
            "pool-a.example.com",
            traffic_rank=60_000,
            model_count=320,
            domain_age_days=200,
            uptime30d=99.4,
            median_ms=700.0,
            rate_grade="L-B",
            support_grade="BASIC",
            channel_tags=["aistudio"],
            owner_cluster_id="CL-POOL-A",
        )
        st_pool_a["version"] = "20261211-225918"

        st_pool_b = _make_station(
            "pool-b.example.com",
            traffic_rank=70_000,
            model_count=320,
            domain_age_days=350,
            uptime30d=99.2,
            median_ms=750.0,
            rate_grade="L-B",
            support_grade="BASIC",
            channel_tags=["aistudio"],
            owner_cluster_id="CL-POOL-B",
        )
        st_pool_b["version"] = "20261211-225918"

        # Pure reverse station -> eliminated
        st_reverse = _make_station(
            "pure-reverse.example.com",
            traffic_rank=40_000,
            model_count=200,
            domain_age_days=300,
            uptime30d=99.0,
            rate_grade="L-B",
            channel_tags=["official_reverse", "kiro"],
        )

        # Self-operated / partnerTier bias check: identical copy with flags flipped must score identically
        st_bias_probe = json.loads(json.dumps(st_official))
        st_bias_probe["domain"] = "official-hub-clone.example.com"
        st_bias_probe["name"] = "official-hub-clone.example.com"
        st_bias_probe["version"] = "v35.9.8"
        st_bias_probe["owner_cluster_id"] = "CL-UNIQUE-CLONE"
        st_bias_probe["isSelfOperated"] = True
        st_bias_probe["partnerTier"] = "platinum"
        st_bias_probe["isAffiliatePartner"] = True

        stations = {
            st["domain"]: st
            for st in (st_official, st_multi, st_pool_a, st_pool_b, st_reverse, st_bias_probe)
        }
        quotes = {
            "gemini-4-carbon": [
                _make_quote(
                    "official-hub.example.com",
                    group_name="vertex-official",
                    input_cny=20.0,
                    output_cny=100.0,
                    cache_cny=2.0,
                    channel_tags=["cloud_enterprise", "official_direct"],
                ),
                _make_quote(
                    "official-hub-clone.example.com",
                    group_name="vertex-official",
                    input_cny=20.0,
                    output_cny=100.0,
                    cache_cny=2.0,
                    channel_tags=["cloud_enterprise", "official_direct"],
                ),
                _make_quote(
                    "multi-hub.example.com",
                    group_name="Gemini-Vertex",
                    input_cny=18.0,
                    output_cny=90.0,
                    cache_cny=1.8,
                    channel_tags=["cloud_enterprise"],
                ),
                _make_quote(
                    "multi-hub.example.com",
                    group_name="reverse-cheap",
                    input_cny=2.0,
                    output_cny=10.0,
                    channel_tags=["official_reverse"],
                ),
                _make_quote(
                    "pool-a.example.com",
                    group_name="Google AI Studio",
                    input_cny=6.0,
                    output_cny=30.0,
                    cache_cny=0.6,
                    channel_tags=["aistudio"],
                ),
                _make_quote(
                    "pool-b.example.com",
                    group_name="Aistudio-2",
                    input_cny=6.5,
                    output_cny=32.5,
                    cache_cny=0.65,
                    channel_tags=["aistudio"],
                ),
                _make_quote(
                    "pure-reverse.example.com",
                    group_name="kiro-gemini",
                    input_cny=1.5,
                    output_cny=7.5,
                    channel_tags=["official_reverse", "kiro"],
                ),
            ]
        }

        self.assertEqual(
            classify_quote_track(quotes["gemini-4-carbon"][0], st_official),
            "track_a_official_enterprise",
        )
        self.assertEqual(
            classify_quote_track(quotes["gemini-4-carbon"][4], st_pool_a),
            "track_b_aistudio_pool",
        )
        self.assertEqual(
            classify_quote_track(quotes["gemini-4-carbon"][6], st_reverse),
            "track_c_reverse_discount",
        )

        bundle = SnapshotBundle(
            data_version="wholesale-test-v1",
            updated_at="2026-12-12T00:00:00Z",
            stations=stations,
            market_quotes=quotes,
            official_prices={
                "gemini-4-carbon": {"in_cny": 29.2, "out_cny": 146.0, "cache_cny": 2.92},
            },
            source_hashes={},
        )

        rfq = _base_rfq_dict(
            title="Wholesale Gemini Dual-Track Test",
            procurement_mode="wholesale",
            wholesale={
                "enabled": True,
                "dual_track": True,
                "allowed_tracks": ["track_a_official_enterprise", "track_b_aistudio_pool"],
                "track_a_max_price_ratio_vs_official": 1.25,
                "track_b_max_price_ratio_vs_official": 0.75,
                "ignore_retail_monthly_cap_for_track_a": True,
                "detect_build_version_spof": True,
            },
            models=[
                {
                    "slug": "gemini-4-carbon",
                    "required": True,
                    "monthly_weight": 1.0,
                    "monthly_input_m": 5.0,
                    "monthly_output_m": 1.0,
                    "max_input_cny": 12.0,  # retail cheap ceiling that Track A bypasses via official ratio!
                    "max_output_cny": 60.0,
                }
            ],
            budget={"monthly_cap_cny": 100.0, "pilot_per_station_cny": 20.0},
            compliance={
                "allowed_rate_grades": ["L-A", "L-B", "L-C"],
                "banned_channel_tags": ["official_reverse", "kiro", "welfare_free"],
                "channel_tag_scope": "quote",
                "require_open_registration": True,
                "require_invoice": False,
                "min_domain_age_days": 90,
                "min_support_grade": "NONE",
                "max_min_topup_cny": 500.0,
                "max_price_hike_30d_pct": 30.0,
            },
        )

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            rfq_path = tmp_path / "rfq-wholesale.json"
            rfq_path.write_text(json.dumps(rfq), encoding="utf-8")
            with patch("procurement.stages.stage0_rfq.load_snapshot_bundle", return_value=bundle):
                s0 = run_stage0(rfq_path, runs_dir=tmp_path / "runs", repo_root=tmp_path)
            run_dir = Path(s0["run_dir"])
            s1 = run_stage1(run_dir)

            # Accounting identity: 5 shortlisted + 1 eliminated (pure-reverse) == 6
            self.assertEqual(s1["input_pool_size"], 6)
            self.assertEqual(s1["shortlist_count"], 5)
            self.assertEqual(sum(s1["elimination_summary"].values()) + s1["shortlist_count"], 6)
            self.assertEqual(s1["elimination_summary"]["banned_channel_tag"], 1)
            self.assertEqual(s1["wholesale_track_counts"]["track_a_official_enterprise"], 3)
            self.assertEqual(s1["wholesale_track_counts"]["track_b_aistudio_pool"], 2)
            self.assertEqual(s1["spof_warnings_count"], 1)

            cand_doc = json.loads((run_dir / "stage-1" / "candidate-list.json").read_text(encoding="utf-8"))
            by_dom = {c["domain"]: c for c in cand_doc["candidates"]}

            # Zero self-operated / partnerTier bias
            self.assertEqual(
                by_dom["official-hub.example.com"]["enterprise_score"],
                by_dom["official-hub-clone.example.com"]["enterprise_score"],
            )
            # Multi-hub picked Track A Vertex quote, not reverse
            self.assertEqual(by_dom["multi-hub.example.com"]["wholesale_track"], "track_a_official_enterprise")
            self.assertEqual(
                by_dom["multi-hub.example.com"]["selected_quotes"]["gemini-4-carbon"]["group_name"],
                "Gemini-Vertex",
            )
            # SPOF detected between pool-a and pool-b
            self.assertEqual(by_dom["pool-a.example.com"]["spof_alert_peers"], ["pool-b.example.com"])
            self.assertEqual(cand_doc["spof_warnings"][0]["spof_kind"], "shared_build_version")
            self.assertEqual(cand_doc["spof_warnings"][0]["fingerprint"], "20261211-225918")

            # Deterministic replay matches SHA-256 identically
            rep = run_stage1(run_dir, replay=True)
            self.assertTrue(rep["sha256_match"])

            # Report contains Dual-Track & SPOF sections
            md = (run_dir / "stage-1" / "shortlist-report.md").read_text(encoding="utf-8")
            self.assertIn("批发双轨分组总览", md)
            self.assertIn("跨站同源 / SPOF 预警", md)
            self.assertIn("20261211-225918", md)

    def test_stage3_gemini_native_wholesale_cases_dry_run_live_and_redaction(self) -> None:
        self.assertEqual(len(ENTERPRISE_BENCHMARK_CASES), 5)
        self.assertEqual(len(GEMINI_WHOLESALE_BENCHMARK_CASES), 5)
        for case in GEMINI_WHOLESALE_BENCHMARK_CASES:
            self.assertLessEqual(case["max_tokens"], 64)

        self.assertEqual(
            _gemini_generate_url("https://api.example.com/v1", "gemini-4-carbon"),
            "https://api.example.com/v1beta/models/gemini-4-carbon:generateContent",
        )
        self.assertEqual(
            _gemini_generate_url("https://api.example.com/v1beta/", "models/gemini-3.8-flash"),
            "https://api.example.com/v1beta/models/gemini-3.8-flash:generateContent",
        )

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run-gemini-s3"
            (run_dir / "stage-0").mkdir(parents=True, exist_ok=True)
            (run_dir / "gates").mkdir(parents=True, exist_ok=True)

            rfq_spec = {
                "title": "Wholesale Gemini Stage 3 Test",
                "procurement_mode": "wholesale",
                "models": [{"slug": "gemini-4-carbon", "required": True, "monthly_weight": 1.0}],
            }
            (run_dir / "stage-0" / "rfq-spec.json").write_text(json.dumps(rfq_spec), encoding="utf-8")
            gate2 = {
                "gate": 2,
                "approved": True,
                "approver": "ops.lead",
                "approved_at": "2026-12-12T00:00:00Z",
                "authorized_pilot_budget_cny": 50.0,
                "approved_domains": ["vertex-hub.example.com"],
            }
            (run_dir / "gates" / "gate-2.json").write_text(json.dumps(gate2), encoding="utf-8")

            # 1) Dry-run auto-selects native gemini protocol for wholesale gemini-* model
            dry = run_stage3_benchmark(run_dir, dry_run=True)
            bm_dry = dry["results_by_domain"]["vertex-hub.example.com"]
            self.assertTrue(bm_dry["dry_run"])
            self.assertEqual(len(bm_dry["cases"]), 5)
            self.assertEqual(bm_dry["cases"][0]["protocol"], "gemini")
            self.assertEqual(bm_dry["cases"][0]["case_id"], "gemini_native_connectivity")

            # 2) Mocked live native Gemini probes + strict AIza key redaction
            fake_key = "AIzaSyFakeWholesaleGeminiTestKey9876543210"
            sec_path = Path(tmp) / "secrets.json"
            sec_path.write_text(
                json.dumps(
                    {
                        "targets": [
                            {
                                "domain": "vertex-hub.example.com",
                                "base_url": "https://vertex-hub.example.com/v1",
                                "api_key": fake_key,
                                "routes": [{"model": "gemini-4-carbon", "protocol": "gemini"}],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )

            seen_urls: list[str] = []
            seen_headers: list[dict[str, str]] = []
            burst_counter = {"n": 0}

            def fake_http_post(url: str, headers: dict[str, str], payload: dict, timeout: float = 30.0):
                seen_urls.append(url)
                seen_headers.append(headers)
                # Ensure key is NEVER passed in URL query string
                self.assertNotIn("key=", url)
                self.assertEqual(headers.get("x-goog-api-key"), fake_key)

                gen_cfg = payload.get("generationConfig") or {}
                if "tools" in payload:
                    return (
                        200,
                        {
                            "modelVersion": "gemini-4-carbon",
                            "candidates": [
                                {
                                    "finishReason": "STOP",
                                    "content": {
                                        "role": "model",
                                        "parts": [
                                            {
                                                "functionCall": {
                                                    "name": "get_exchange_rate",
                                                    "args": {"base": "USD", "quote": "CNY"},
                                                }
                                            }
                                        ],
                                    },
                                }
                            ],
                        },
                        42.0,
                    )
                if "systemInstruction" in payload:
                    user_txt = payload["contents"][0]["parts"][0]["text"]
                    cached = 1024 if "G-002" in user_txt else 0
                    return (
                        200,
                        {
                            "modelVersion": "gemini-4-carbon",
                            "candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": "OK"}]}}],
                            "usageMetadata": {
                                "promptTokenCount": 1100,
                                "cachedContentTokenCount": cached,
                                "candidatesTokenCount": 4,
                                "thoughtsTokenCount": 0,
                            },
                        },
                        55.0,
                    )
                if "thinkingConfig" in gen_cfg:
                    # Simulate explicit HTTP 400 rejecting non-default thinkingConfig & leaking key in error message
                    return (
                        400,
                        {"error": {"message": f"Unsupported thinkingConfig for key {fake_key}"}},
                        30.0,
                    )
                user_txt = payload["contents"][0]["parts"][0]["text"]
                if user_txt.startswith("Reply B"):
                    burst_counter["n"] += 1
                    if burst_counter["n"] == 5:
                        return 429, {"error": {"message": "RESOURCE_EXHAUSTED"}}, 65.0
                    return (
                        200,
                        {
                            "modelVersion": "gemini-4-carbon",
                            "candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": "B"}]}}],
                        },
                        50.0,
                    )
                return (
                    200,
                    {
                        "modelVersion": "gemini-4-carbon",
                        "candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": "OK"}]}}],
                        "usageMetadata": {"promptTokenCount": 12, "candidatesTokenCount": 2, "totalTokenCount": 14},
                    },
                    35.0,
                )

            with patch("procurement.stages.stage3_benchmark._http_post_json", side_effect=fake_http_post):
                live = run_stage3_benchmark(run_dir, secrets_config_path=sec_path, dry_run=False)

            bm_live = live["results_by_domain"]["vertex-hub.example.com"]
            self.assertFalse(bm_live["dry_run"])
            by_cid = {c["case_id"]: c for c in bm_live["cases"]}
            self.assertTrue(by_cid["gemini_native_connectivity"]["ok"])
            self.assertTrue(by_cid["gemini_native_connectivity"]["model_echo_match"])
            self.assertTrue(by_cid["gemini_function_calling_integrity"]["ok"])
            self.assertTrue(by_cid["gemini_system_and_cache_accounting"]["cache_hit"])
            self.assertEqual(by_cid["gemini_system_and_cache_accounting"]["cached_tokens"], 1024)
            # Explicit 400 recorded without silent stripping
            self.assertFalse(by_cid["gemini_param_and_thinking_boundary"]["ok"])
            self.assertTrue(by_cid["gemini_param_and_thinking_boundary"]["rejected_non_default_param"])
            self.assertFalse(by_cid["gemini_param_and_thinking_boundary"]["param_stripped"])
            # 5-concurrency burst recorded 1 rate limit (429)
            self.assertEqual(by_cid["gemini_wholesale_burst_stability"]["concurrency"], 5)
            self.assertEqual(by_cid["gemini_wholesale_burst_stability"]["ok_count"], 4)
            self.assertEqual(by_cid["gemini_wholesale_burst_stability"]["rate_limited_429_count"], 1)

            # Secret leak scan MUST find 0 leaks even though upstream echoed fake_key!
            self.assertEqual(scan_dir_for_secret_leaks(run_dir, extra_secrets={fake_key}), [])

    def test_stage25_unmasked_key_reveal_and_screenshot_quality_gates(self) -> None:
        import sys
        from procurement.stages.stage25_onboarding import (
            REQUIRED_POST_LOGIN_VIEWS,
            evaluate_post_login_pack,
            init_stage25_onboarding,
            record_post_login_evidence,
            validate_screenshot_page_url,
        )

        tools_dir = str(Path(__file__).resolve().parents[2] / "tools")
        if tools_dir not in sys.path:
            sys.path.insert(0, tools_dir)
        import mcp_stage25_onboard as onboard

        # 1) Masked key detection & POST /api/token/{id}/key reveal
        self.assertTrue(onboard.is_masked_token_key("sk-abcde***12345"))
        self.assertTrue(onboard.is_masked_token_key("short"))
        full_unmasked = "sk-UnmaskedRealProbeKey1234567890ABCDEF1234567890"
        self.assertFalse(onboard.is_masked_token_key(full_unmasked))

        class FakeSess:
            def __init__(self) -> None:
                self.calls: list[tuple[str, str]] = []
                self.extra_headers: dict[str, str] = {}

            def request_json(self, method: str, path: str, json_body=None, timeout: int = 16):
                self.calls.append((method, path))
                if method == "POST" and path == "/api/token/42/key":
                    return 200, {"success": True, "data": {"key": full_unmasked}}, ""
                if method == "GET" and path == "/v1/models":
                    return 200, {"data": [{"id": "gemini-4-carbon"}, {"id": "gemini-4-argon"}]}, ""
                return 404, {}, "not_found"

        sess = FakeSess()
        key_val, revealed = onboard.reveal_full_token_key(sess, {"id": 42, "key": "sk-1234*****6789"})
        self.assertEqual(key_val, full_unmasked)
        self.assertTrue(revealed)
        self.assertIn(("POST", "/api/token/42/key"), sess.calls)

        v1_probe = onboard.probe_v1_models_with_key(sess, key_val)
        self.assertEqual(v1_probe["http_status"], 200)
        self.assertEqual(v1_probe["models_count"], 2)
        self.assertEqual(v1_probe["target_models_callable"], ["gemini-4-carbon", "gemini-4-argon"])

        # 2) Post-login route validation rejects /403, /sign-in, and pricing->/dashboard/overview
        self.assertIsNotNone(validate_screenshot_page_url("03_pricing_logged_in", "https://site.example/403"))
        self.assertIsNotNone(validate_screenshot_page_url("02_wallet_topup", "https://site.example/sign-in"))
        self.assertIsNotNone(
            validate_screenshot_page_url("03_pricing_logged_in", "https://site.example/dashboard/overview")
        )
        self.assertIsNone(validate_screenshot_page_url("03_pricing_logged_in", "https://site.example/pricing"))
        self.assertFalse(onboard.is_valid_post_login_page("https://site.example/403", "403 Forbidden 无权访问"))
        self.assertTrue(onboard.is_valid_post_login_page("https://site.example/pricing", "模型广场 " + "x" * 80))

        # 3) Stage 2.5 pack evaluation catches small real PNG, duplicate SHA-256, and misrouted URLs
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            st = _make_station("shot-check.example.com", traffic_rank=20_000, model_count=100, rate_grade="L-B")
            bundle = SnapshotBundle(
                data_version="s25-test-v1",
                updated_at="2026-12-12T00:00:00Z",
                stations={st["domain"]: st},
                market_quotes={"gemini-4-carbon": [_make_quote(st["domain"], input_cny=5.0, output_cny=25.0)]},
                official_prices={"gemini-4-carbon": {"in_cny": 29.2, "out_cny": 146.0}},
                source_hashes={},
            )
            rfq = _base_rfq_dict(
                models=[{"slug": "gemini-4-carbon", "required": True, "monthly_weight": 1.0, "max_input_cny": 30.0, "max_output_cny": 150.0, "max_monthly_cny": 500.0}],
                compliance={"allowed_rate_grades": ["L-A", "L-B", "L-C"], "banned_channel_tags": [], "require_open_registration": True, "require_invoice": False, "min_domain_age_days": 90, "min_support_grade": "NONE", "max_min_topup_cny": 500.0, "max_price_hike_30d_pct": 30.0},
            )
            rfq_path = tmp_path / "rfq.json"
            rfq_path.write_text(json.dumps(rfq), encoding="utf-8")
            with patch("procurement.stages.stage0_rfq.load_snapshot_bundle", return_value=bundle):
                s0 = run_stage0(rfq_path, runs_dir=tmp_path / "runs", repo_root=tmp_path)
            run_dir = Path(s0["run_dir"])
            run_stage1(run_dir)
            init_stage25_onboarding(run_dir, top_k=5)

            shots_dir = run_dir / "stage-2.5" / "shot-check.example.com" / "shots"
            # Write identical tiny real-PNG-header files (<10KB) -> must fail both tiny-PNG and duplicate-hash checks
            tiny_png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR" + b"\x00" * 5800
            bad_shots = {}
            for spec in REQUIRED_POST_LOGIN_VIEWS:
                if not spec["required_for_delivery"]:
                    continue
                (shots_dir / spec["filename"]).write_bytes(tiny_png)
                bad_shots[spec["view_id"]] = {
                    "status": "captured",
                    "page_url": "https://shot-check.example.com/403"
                    if spec["view_id"] == "03_pricing_logged_in"
                    else f"https://shot-check.example.com/{spec['view_id']}",
                }

            rec_bad = record_post_login_evidence(
                run_dir,
                domain="shot-check.example.com",
                evidence={
                    "account": {"status": "logged_in", "account_handle_masked": "u***@x.com"},
                    "console_wallet": {"rate_verified_post_login": True, "topup_exchange_rate_cny_per_usd": 1.0},
                    "console_pricing": {"target_models_logged_in": [{"slug": "gemini-4-carbon", "logged_in_verified": True}]},
                    "console_tokens": {"test_key_created": True},
                    "screenshots": bad_shots,
                },
            )
            self.assertEqual(rec_bad["deliverable_status"], "PARTIAL_POST_LOGIN")
            joined = " | ".join(rec_bad["missing_requirements"])
            self.assertIn("real PNG too small", joined)
            self.assertIn("duplicate_sha256", joined)
            self.assertIn("invalid post-login route '/403'", joined)

            # Confirm bytes is recorded on disk (never None)
            pack_doc = json.loads(Path(rec_bad["pack_path"]).read_text(encoding="utf-8"))
            self.assertEqual(pack_doc["screenshots"]["01_dashboard"]["bytes"], len(tiny_png))

    def test_stage4_heterogeneity_blocks_shared_build_version_and_spof_peers(self) -> None:
        from procurement.stages.stage4_portfolio import check_heterogeneity, run_stage4_portfolio

        st_openlux = _make_station(
            "api.openlux.ai",
            traffic_rank=10_000,
            model_count=320,
            owner_cluster_id="CL-OPENLUX",
            infra={"ip": "10.0.1.1", "asn": 1001, "cdn": "Cloudflare"},
            channel_tags=["aistudio"],
            rate_grade="L-B",
        )
        st_openlux["version"] = "20261211-225918"

        st_llmapi = _make_station(
            "llm-api.net",
            traffic_rank=20_000,
            model_count=320,
            owner_cluster_id="CL-LLMAPI",
            infra={"ip": "10.0.2.2", "asn": 2002, "cdn": "AWS"},
            channel_tags=["aistudio"],
            rate_grade="L-B",
        )
        st_llmapi["version"] = "20261211-225918"

        st_independent = _make_station(
            "api.apiyi.com",
            traffic_rank=30_000,
            model_count=280,
            owner_cluster_id="CL-APIYI",
            infra={"ip": "10.0.3.3", "asn": 3003, "cdn": "Alibaba"},
            channel_tags=["official_direct"],
            rate_grade="L-B",
        )
        st_independent["version"] = "v35.9.7"

        # Direct heterogeneity check rejects shared build_version
        div_same_build = check_heterogeneity(st_openlux, st_llmapi)
        self.assertFalse(div_same_build["build_version_distinct"])
        self.assertFalse(div_same_build["passed"])

        div_indep = check_heterogeneity(st_openlux, st_independent)
        self.assertTrue(div_indep["build_version_distinct"])
        self.assertTrue(div_indep["passed"])

        # End-to-end Stage 1 -> Stage 4 must NOT pair api.openlux.ai + llm-api.net as primary/hot_backup
        bundle = SnapshotBundle(
            data_version="s4-spof-test",
            updated_at="2026-12-12T00:00:00Z",
            stations={st["domain"]: st for st in (st_openlux, st_llmapi, st_independent)},
            market_quotes={
                "gemini-4-carbon": [
                    _make_quote("api.openlux.ai", group_name="Google AI Studio", input_cny=6.0, output_cny=30.0, channel_tags=["aistudio"]),
                    _make_quote("llm-api.net", group_name="Google AI Studio", input_cny=6.2, output_cny=31.0, channel_tags=["aistudio"]),
                    _make_quote("api.apiyi.com", group_name="official", input_cny=20.0, output_cny=100.0, channel_tags=["official_direct"]),
                ]
            },
            official_prices={"gemini-4-carbon": {"in_cny": 29.2, "out_cny": 146.0}},
            source_hashes={},
        )
        rfq = _base_rfq_dict(
            procurement_mode="wholesale",
            wholesale={
                "enabled": True,
                "dual_track": True,
                "allowed_tracks": ["track_a_official_enterprise", "track_b_aistudio_pool"],
                "track_a_max_price_ratio_vs_official": 1.25,
                "track_b_max_price_ratio_vs_official": 0.75,
                "ignore_retail_monthly_cap_for_track_a": True,
                "detect_build_version_spof": True,
            },
            models=[{"slug": "gemini-4-carbon", "required": True, "monthly_weight": 1.0, "max_input_cny": 30.0, "max_output_cny": 150.0, "max_monthly_cny": 500.0}],
            compliance={"allowed_rate_grades": ["L-A", "L-B", "L-C"], "banned_channel_tags": [], "require_open_registration": True, "require_invoice": False, "min_domain_age_days": 90, "min_support_grade": "NONE", "max_min_topup_cny": 500.0, "max_price_hike_30d_pct": 30.0},
        )
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            rfq_path = tmp_path / "rfq.json"
            rfq_path.write_text(json.dumps(rfq), encoding="utf-8")
            with patch("procurement.stages.stage0_rfq.load_snapshot_bundle", return_value=bundle):
                s0 = run_stage0(rfq_path, runs_dir=tmp_path / "runs", repo_root=tmp_path)
            run_dir = Path(s0["run_dir"])
            run_stage1(run_dir)
            s4 = run_stage4_portfolio(run_dir)
            alloc = s4["allocations"][0]
            pair = {alloc["primary"]["domain"], alloc["hot_backup"]["domain"]}
            self.assertNotEqual(pair, {"api.openlux.ai", "llm-api.net"})
            self.assertTrue(alloc["diversity_checks"]["build_version_distinct"])
            self.assertTrue(alloc["diversity_checks"]["spof_peers_distinct"])
            self.assertTrue(alloc["diversity_checks"]["passed"])

    def test_soft404_rejection_and_stage4_stage25_price_spike_ejection(self) -> None:
        """Soft-404 inside long SPA sidebar shells must be rejected, and Stage 4 must eject Stage 2.5 price spikes."""
        import sys

        repo_root = Path(__file__).resolve().parent.parent.parent
        tools_dir = str(repo_root / "tools")
        if tools_dir not in sys.path:
            sys.path.insert(0, tools_dir)
        from mcp_stage25_onboard import is_valid_post_login_page
        from procurement.stages.stage4_portfolio import run_stage4_portfolio

        # Soft-404 inside a 500-char dashboard shell (previously bypassed len < 350 check!)
        long_sidebar_404 = ("仪表盘 API令牌 日志 钱包 模型广场 个人设置 " * 15) + "\n404\n抱歉，您访问的页面不存在\n返回首页"
        self.assertGreater(len(long_sidebar_404), 350)
        self.assertFalse(is_valid_post_login_page("https://easymax.ai/dashboard/models", long_sidebar_404))
        self.assertTrue(
            is_valid_post_login_page(
                "https://botcf.com/pricing",
                "模型广场 gemini-4-carbon 按量计费 输入倍率 37.5 输出倍率 4.0 分组 😭gemini-ultra " * 4,
                require_any_keywords=("模型", "倍率", "gemini"),
            )
        )

        # Stage 4 must override snapshot with Stage 2.5 logged-in pricing and eject extreme spike (¥315/M)
        st_primary = _make_station(
            "primary.example.com",
            traffic_rank=20_000,
            model_count=200,
            owner_cluster_id="CL-P",
            infra={"ip": "10.1.1.1", "asn": 1001, "cdn": "CF"},
            channel_tags=["official_direct"],
            rate_grade="L-B",
        )
        st_spike = _make_station(
            "spiked.example.com",
            traffic_rank=25_000,
            model_count=200,
            owner_cluster_id="CL-S",
            infra={"ip": "10.2.2.2", "asn": 2002, "cdn": "Ali"},
            channel_tags=["official_direct"],
            rate_grade="L-B",
        )
        st_clean = _make_station(
            "clean.example.com",
            traffic_rank=40_000,
            model_count=200,
            owner_cluster_id="CL-C",
            infra={"ip": "10.3.3.3", "asn": 3003, "cdn": "OVH"},
            channel_tags=["official_direct"],
            rate_grade="L-B",
        )
        bundle = SnapshotBundle(
            data_version="s4-spike-test",
            updated_at="2026-12-12T00:00:00Z",
            stations={st["domain"]: st for st in (st_primary, st_spike, st_clean)},
            market_quotes={
                "gemini-4-carbon": [
                    _make_quote("primary.example.com", group_name="official", input_cny=20.0, output_cny=100.0, channel_tags=["official_direct"]),
                    _make_quote("spiked.example.com", group_name="gemini", input_cny=12.0, output_cny=60.0, channel_tags=["official_direct"]),
                    _make_quote("clean.example.com", group_name="official", input_cny=22.0, output_cny=110.0, channel_tags=["official_direct"]),
                ]
            },
            official_prices={"gemini-4-carbon": {"in_cny": 29.2, "out_cny": 146.0}},
            source_hashes={},
        )
        rfq = _base_rfq_dict(
            procurement_mode="wholesale",
            wholesale={
                "enabled": True,
                "dual_track": True,
                "allowed_tracks": ["track_a_official_enterprise", "track_b_aistudio_pool"],
                "track_a_max_price_ratio_vs_official": 1.25,
                "track_b_max_price_ratio_vs_official": 0.75,
                "ignore_retail_monthly_cap_for_track_a": True,
                "detect_build_version_spof": True,
            },
            models=[{"slug": "gemini-4-carbon", "required": True, "monthly_weight": 1.0, "max_input_cny": 30.0, "max_output_cny": 150.0, "max_monthly_cny": 500.0}],
            compliance={"allowed_rate_grades": ["L-A", "L-B", "L-C"], "banned_channel_tags": [], "require_open_registration": True, "require_invoice": False, "min_domain_age_days": 90, "min_support_grade": "NONE", "max_min_topup_cny": 500.0, "max_price_hike_30d_pct": 30.0},
        )
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            rfq_path = tmp_path / "rfq.json"
            rfq_path.write_text(json.dumps(rfq), encoding="utf-8")
            with patch("procurement.stages.stage0_rfq.load_snapshot_bundle", return_value=bundle):
                s0 = run_stage0(rfq_path, runs_dir=tmp_path / "runs", repo_root=tmp_path)
            run_dir = Path(s0["run_dir"])
            run_stage1(run_dir)
            # Inject Stage 2.5 verified spike pack for spiked.example.com (¥315 / ¥1260)
            s25_dom = run_dir / "stage-2.5" / "spiked.example.com"
            s25_dom.mkdir(parents=True, exist_ok=True)
            (s25_dom / "post-login-pack.json").write_text(
                json.dumps(
                    {
                        "domain": "spiked.example.com",
                        "deliverable_status": "DELIVERABLE_COMPLETE",
                        "console_wallet": {"rate_verified_post_login": True, "topup_exchange_rate_cny_per_usd": 1.4},
                        "console_pricing": {
                            "target_models_logged_in": [
                                {
                                    "slug": "gemini-4-carbon",
                                    "logged_in_verified": True,
                                    "logged_in_group_name": "gemini",
                                    "logged_in_input_cny": 315.0,
                                    "logged_in_output_cny": 1260.0,
                                }
                            ]
                        },
                    }
                ),
                encoding="utf-8",
            )
            s4 = run_stage4_portfolio(run_dir)
            alloc = s4["allocations"][0]
            selected_pair = {alloc["primary"]["domain"], alloc["hot_backup"]["domain"]}
            self.assertEqual(selected_pair, {"primary.example.com", "clean.example.com"})
            self.assertNotIn("spiked.example.com", selected_pair)
            self.assertEqual(len(alloc["rejected_price_spike_candidates"]), 1)
            self.assertEqual(alloc["rejected_price_spike_candidates"][0]["domain"], "spiked.example.com")
            md = (run_dir / "stage-4" / "decision-pack.md").read_text(encoding="utf-8")
            self.assertIn("BLOCKED_NOT_DELIVERABLE", md)
            self.assertIn("spiked.example.com", md)

    def test_stage4_wholesale_v2_trap375_per_call_guard_and_evidence_tier_priority(self) -> None:
        """Stage 4 wholesale v2 must eject 37.5 default-ratio traps & per-call units, prioritize DELIVERABLE_COMPLETE, and emit dual-track allocations."""
        from procurement.stages.stage4_portfolio import run_stage4_portfolio

        st_unlogged = _make_station(
            "unlogged-top.example.com",
            traffic_rank=5_000,
            model_count=400,
            owner_cluster_id="CL-U",
            infra={"ip": "10.10.1.1", "asn": 1001, "cdn": "OVH", "protocols": {"gemini": True, "openai": True}},
            channel_tags=["official_direct"],
            rate_grade="L-B",
        )
        st_trap = _make_station(
            "trap375.example.com",
            traffic_rank=15_000,
            model_count=200,
            owner_cluster_id="CL-T",
            infra={"ip": "10.10.2.2", "asn": 2002, "cdn": "CF", "protocols": {"gemini": True, "openai": True}},
            channel_tags=["official_direct"],
            rate_grade="L-B",
        )
        st_percall = _make_station(
            "percall.example.com",
            traffic_rank=20_000,
            model_count=150,
            owner_cluster_id="CL-P",
            infra={"ip": "10.10.3.3", "asn": 3003, "cdn": "Ali", "protocols": {"gemini": True, "openai": True}},
            channel_tags=["official_direct"],
            rate_grade="L-B",
        )
        st_verified_a = _make_station(
            "verified-a.example.com",
            traffic_rank=50_000,
            model_count=120,
            owner_cluster_id="CL-VA",
            infra={"ip": "10.10.4.4", "asn": 4004, "cdn": "Sharktech", "protocols": {"gemini": True, "openai": True}},
            channel_tags=["aistudio"],
            rate_grade="L-B",
        )
        st_verified_b = _make_station(
            "verified-b.example.com",
            traffic_rank=60_000,
            model_count=120,
            owner_cluster_id="CL-VB",
            infra={"ip": "10.10.5.5", "asn": 5005, "cdn": "Aliyun", "protocols": {"gemini": True, "openai": True}},
            channel_tags=["official_direct"],
            rate_grade="L-B",
        )

        bundle = SnapshotBundle(
            data_version="s4-v2-metrics-test",
            updated_at="2026-12-12T00:00:00Z",
            stations={s["domain"]: s for s in (st_unlogged, st_trap, st_percall, st_verified_a, st_verified_b)},
            market_quotes={
                "gemini-4-carbon": [
                    _make_quote("unlogged-top.example.com", group_name="default", input_cny=14.0, output_cny=70.0, channel_tags=["official_direct"]),
                    _make_quote("trap375.example.com", group_name="gemini", input_cny=2.0, output_cny=10.0, channel_tags=["official_direct"]),
                    _make_quote("percall.example.com", group_name="default", input_cny=1.0, output_cny=5.0, channel_tags=["official_direct"]),
                    _make_quote("verified-a.example.com", group_name="gemini Ultra", input_cny=1.8, output_cny=9.0, channel_tags=["aistudio"]),
                    _make_quote("verified-b.example.com", group_name="gemini", input_cny=3.2, output_cny=16.0, channel_tags=["official_direct"]),
                ]
            },
            official_prices={"gemini-4-carbon": {"in_cny": 14.5, "out_cny": 87.0, "cache_cny": 1.45}},
            source_hashes={},
        )
        rfq = _base_rfq_dict(
            procurement_mode="wholesale",
            wholesale={
                "enabled": True,
                "dual_track": True,
                "allowed_tracks": ["track_a_official_enterprise", "track_b_aistudio_pool"],
                "track_a_max_price_ratio_vs_official": 1.25,
                "track_b_max_price_ratio_vs_official": 0.75,
                "ignore_retail_monthly_cap_for_track_a": True,
                "detect_build_version_spof": True,
            },
            models=[{"slug": "gemini-4-carbon", "required": True, "monthly_weight": 1.0, "monthly_input_m": 20.0, "monthly_output_m": 4.0, "monthly_cache_m": 20.0, "max_input_cny": 15.0, "max_output_cny": 90.0}],
            compliance={"allowed_rate_grades": ["L-A", "L-B", "L-C"], "banned_channel_tags": [], "require_open_registration": True, "require_invoice": False, "min_domain_age_days": 90, "min_support_grade": "NONE", "max_min_topup_cny": 500.0, "max_price_hike_30d_pct": 30.0},
        )

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            rfq_path = tmp_path / "rfq.json"
            rfq_path.write_text(json.dumps(rfq), encoding="utf-8")
            with patch("procurement.stages.stage0_rfq.load_snapshot_bundle", return_value=bundle):
                s0 = run_stage0(rfq_path, runs_dir=tmp_path / "runs", repo_root=tmp_path)
            run_dir = Path(s0["run_dir"])
            run_stage1(run_dir)

            def write_s25(dom: str, item: dict, compliance: dict | None = None) -> None:
                d = run_dir / "stage-2.5" / dom
                d.mkdir(parents=True, exist_ok=True)
                (d / "post-login-pack.json").write_text(
                    json.dumps(
                        {
                            "domain": dom,
                            "deliverable_status": "DELIVERABLE_COMPLETE",
                            "console_wallet": {"rate_verified_post_login": True, "topup_exchange_rate_cny_per_usd": 1.0, "min_topup_cny": 1.0, "pay_methods_observed": ["alipay", "usdt"]},
                            "console_tokens": {"test_key_created": True, "v1_models_http": 200, "v1_target_models": ["gemini-4-carbon"]},
                            "console_compliance": compliance or {"non_commercial_notice_hit": False},
                            "console_pricing": {"target_models_logged_in": [item]},
                        }
                    ),
                    encoding="utf-8",
                )

            write_s25("trap375.example.com", {"slug": "gemini-4-carbon", "logged_in_verified": True, "logged_in_group_name": "gemini", "logged_in_input_cny": 41.25, "logged_in_output_cny": 165.0, "diff_note": "登录态 /api/pricing: model_ratio=37.5, cr=4.0, group=gemini(0.55x), price=1.0"})
            write_s25("percall.example.com", {"slug": "gemini-4-carbon", "logged_in_verified": True, "logged_in_group_name": "default", "logged_in_input_cny": 0.18, "logged_in_output_cny": 0.18, "diff_note": "登录态 /api/pricing 按次计费: model_price=0.18 => ¥0.18/次"})
            write_s25("verified-a.example.com", {"slug": "gemini-4-carbon", "logged_in_verified": True, "logged_in_group_name": "gemini Ultra", "logged_in_input_cny": 1.8, "logged_in_output_cny": 9.0, "diff_note": "登录态 /api/pricing: model_ratio=2.0, cr=5.0, group=gemini Ultra(0.45x), price=1.0", "all_groups_pricing": [{"group": "gemini Ultra", "group_ratio": 0.45, "quota_type": 0, "input_cny": 1.8, "output_cny": 9.0}]})
            write_s25("verified-b.example.com", {"slug": "gemini-4-carbon", "logged_in_verified": True, "logged_in_group_name": "gemini", "logged_in_input_cny": 3.2, "logged_in_output_cny": 16.0, "diff_note": "登录态 /api/pricing: model_ratio=2.0, cr=5.0, group=gemini(2.0x), price=0.4", "all_groups_pricing": [{"group": "gemini", "group_ratio": 2.0, "quota_type": 0, "input_cny": 3.2, "output_cny": 16.0}, {"group": "gemini_满血", "group_ratio": 9.0, "quota_type": 0, "input_cny": 14.4, "output_cny": 72.0}]})

            s4 = run_stage4_portfolio(run_dir)
            alloc = s4["allocations"][0]
            # DELIVERABLE_COMPLETE verified stations must beat unlogged Stage 1 #1
            self.assertEqual(alloc["primary"]["domain"], "verified-a.example.com")
            self.assertEqual(alloc["hot_backup"]["domain"], "verified-b.example.com")
            self.assertIn("wholesale_kpi", alloc["primary"])
            # Both trap375 and percall must be rejected with explicit codes
            rej_by_dom = {r["domain"]: r["rejection_code"] for r in alloc["rejected_price_spike_candidates"]}
            self.assertEqual(rej_by_dom["trap375.example.com"], "NEWAPI_DEFAULT_RATIO_37_5_TRAP")
            self.assertEqual(rej_by_dom["percall.example.com"], "PER_CALL_UNIT_MISMATCH")
            # Dual-track breakdown must exist and put verified-b gemini_满血 in Track A
            self.assertIn("dual_track_allocations", s4)
            ta_prim = s4["dual_track_allocations"]["track_a"][0]["primary"]
            self.assertEqual(ta_prim["domain"], "verified-b.example.com")
            self.assertEqual(ta_prim["group_name"], "gemini_满血")

            # Now mark verified-a with non-commercial / anti-resale live notice -> must be ejected!
            write_s25(
                "verified-a.example.com",
                {"slug": "gemini-4-carbon", "logged_in_verified": True, "logged_in_group_name": "gemini Ultra", "logged_in_input_cny": 1.8, "logged_in_output_cny": 9.0, "diff_note": "登录态 /api/pricing: model_ratio=2.0, cr=5.0, group=gemini Ultra(0.45x), price=1.0"},
                compliance={"non_commercial_notice_hit": True, "non_commercial_notice_reason": "仅限内部自用，严禁批量请求与转售"},
            )
            s4_nc = run_stage4_portfolio(run_dir)
            alloc_nc = s4_nc["allocations"][0]
            self.assertEqual(alloc_nc["primary"]["domain"], "verified-b.example.com")
            rej_nc = {r["domain"]: r["rejection_code"] for r in alloc_nc["rejected_price_spike_candidates"]}
            self.assertEqual(rej_nc["verified-a.example.com"], "NON_COMMERCIAL_OR_ANTI_RESALE_TERMS")


if __name__ == "__main__":
    unittest.main()
